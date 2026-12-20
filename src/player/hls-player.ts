/**
 * An HLS player on Media Source Extensions.
 *
 * One Stream per playlist being followed (the variant, plus a separate audio
 * rendition when there is one). Each Stream downloads segments ahead of the
 * playhead, converts them to fMP4 if needed, and appends them to one
 * SourceBuffer per track kind. A timer keeps the buffer topped up, evicts what
 * is behind the playhead, and lets ABR pick the variant for the next segment.
 */
import { parsePlaylist } from '../hls/playlist.ts';
import type { ByteRange, MediaPlaylist, Variant } from '../hls/types.ts';
import type { Net } from '../net/net.ts';
import { readStartTime, readTimescales } from '../transmux/mp4-read.ts';
import { Transmuxer } from '../transmux/transmuxer.ts';
import { ThroughputEstimator, chooseVariant, initialVariant } from './abr.ts';
import { BufferQueue } from './buffer-queue.ts';
import { bufferedAhead, evictionRange, isBuffered, segmentIndexAt } from './buffer.ts';
import { selectVariants, sniffFormat, splitCodecs, type SegmentFormat } from './variants.ts';

export type TrackKind = 'video' | 'audio' | 'muxed';

export interface PlayerConfig {
  /** Seconds to keep buffered ahead of the playhead. */
  bufferTarget: number;
  /** Seconds to keep behind the playhead for short seeks back. */
  backBuffer: number;
  /** Attempts per segment before giving up. */
  maxRetries: number;
}

export const DEFAULT_CONFIG: PlayerConfig = { bufferTarget: 30, backBuffer: 20, maxRetries: 3 };

export interface PlayerStats {
  format: SegmentFormat | null;
  rendition: {
    index: number;
    count: number;
    bandwidth: number;
    width?: number;
    height?: number;
    codecs: string;
  } | null;
  bufferAhead: Partial<Record<TrackKind, number>>;
  throughput: number | null;
  abrReason: string;
  switches: number;
  droppedFrames: number;
  totalFrames: number;
  /** Media time minus playlist time, applied as -timestampOffset. */
  timeOffset: number;
}

interface Output {
  kind: TrackKind;
  mime: string;
  init: Uint8Array | null;
  data: Uint8Array;
  /** Media-clock start of the data, in seconds, when known. */
  startTime: number | null;
  width?: number;
  height?: number;
}

class Stream {
  readonly name: 'main' | 'audio';
  playlist: MediaPlaylist;
  nextIndex = 0;
  loading: AbortController | null = null;
  /** The segment the current load fetches, once chosen (after any quality switch). */
  loadingIndex: number | null = null;
  ended = false;
  failures = 0;
  retryAt = 0;
  format: SegmentFormat | null = null;
  readonly transmuxer = new Transmuxer();
  /** SourceBuffers this stream appends to. */
  feeds: TrackKind[] = [];
  /** Changes on seeks, so late results from before a seek are dropped. */
  generation = 0;
  // fMP4 passthrough state.
  fmp4Kind: TrackKind = 'muxed';
  fmp4Mime = '';
  lastInitKey: string | null = null;
  timescales: Map<number, number> | null = null;

  constructor(name: 'main' | 'audio', playlist: MediaPlaylist) {
    this.name = name;
    this.playlist = playlist;
  }
}

class HttpError extends Error {
  override name = 'HttpError';
}

export function canUseMse(): boolean {
  return typeof window !== 'undefined' && typeof window.MediaSource === 'function';
}

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

function isSupported(codec: string, kind: 'video' | 'audio'): boolean {
  return MediaSource.isTypeSupported(`${kind}/mp4; codecs="${codec}"`);
}

export class HlsPlayer {
  onError: ((message: string) => void) | null = null;

  private readonly video: HTMLVideoElement;
  private readonly net: Net;
  private readonly config: PlayerConfig;
  private bufferTarget: number;

  private mediaSource: MediaSource | null = null;
  private objectUrl: string | null = null;
  private readonly queues = new Map<TrackKind, BufferQueue>();
  private readonly mimes = new Map<TrackKind, string>();
  private streams: Stream[] = [];
  private main: Stream | null = null;

  private variants: Variant[] = [];
  private current = 0;
  private readonly playlists = new Map<string, Promise<MediaPlaylist>>();
  private readonly estimator = new ThroughputEstimator();
  private lastSwitchAt = 0;
  private switches = 0;
  private abrReason = 'starting';
  private videoSize: { width: number; height: number } | null = null;
  private timeOffset = 0;

  private timer: ReturnType<typeof setInterval> | null = null;
  private evicting = new Set<TrackKind>();
  private destroyed = false;

  constructor(video: HTMLVideoElement, net: Net, config: Partial<PlayerConfig> = {}) {
    this.video = video;
    this.net = net;
    this.config = { ...DEFAULT_CONFIG, ...config };
    this.bufferTarget = this.config.bufferTarget;
  }

  async load(url: string): Promise<void> {
    try {
      await this.start(url);
    } catch (error) {
      if (!this.destroyed) this.fail(error);
    }
  }

  destroy(): void {
    this.destroyed = true;
    if (this.timer) clearInterval(this.timer);
    this.video.removeEventListener('seeking', this.onSeeking);
    for (const stream of this.streams) stream.loading?.abort();
    for (const queue of this.queues.values()) queue.destroy();
    this.queues.clear();
    this.video.removeAttribute('src');
    this.video.load();
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
  }

  stats(): PlayerStats {
    const variant = this.variants[this.current];
    const time = this.video.currentTime;
    const ahead: Partial<Record<TrackKind, number>> = {};
    for (const [kind, queue] of this.queues) ahead[kind] = bufferedAhead(queue.buffered(), time);
    const quality = this.video.getVideoPlaybackQuality?.();
    return {
      format: this.main?.format ?? null,
      rendition: variant
        ? {
            index: this.current,
            count: this.variants.length,
            bandwidth: variant.bandwidth,
            ...(this.videoSize ?? variant.resolution ?? {}),
            codecs: variant.codecs.join(', '),
          }
        : null,
      bufferAhead: ahead,
      throughput: this.estimator.estimate(),
      abrReason: this.abrReason,
      switches: this.switches,
      droppedFrames: quality?.droppedVideoFrames ?? 0,
      totalFrames: quality?.totalVideoFrames ?? 0,
      timeOffset: this.timeOffset,
    };
  }

  // ---- Startup ----

  private async start(url: string): Promise<void> {
    const mediaSource = new MediaSource();
    this.mediaSource = mediaSource;
    const opened = new Promise<void>((resolve) =>
      mediaSource.addEventListener('sourceopen', () => resolve(), { once: true }),
    );
    this.objectUrl = URL.createObjectURL(mediaSource);
    this.video.src = this.objectUrl;

    const { text, url: base } = await this.fetchText(url);
    const playlist = parsePlaylist(text, base);
    let audioUri: string | null = null;
    if (playlist.type === 'master') {
      const selection = selectVariants(playlist, isSupported);
      if (selection.variants.length === 0) {
        throw new Error('None of this stream’s renditions use codecs this browser can play.');
      }
      this.variants = selection.variants;
      audioUri = selection.audio?.uri ?? null;
    } else {
      this.variants = [{ uri: base, bandwidth: 0, codecs: [] }];
      this.playlists.set(base, Promise.resolve(playlist));
    }
    this.current = initialVariant(this.variants.map((v) => v.bandwidth));
    const variant = this.variants[this.current];
    if (!variant) throw new Error('No variant to play.');

    const [mainPlaylist, audioPlaylist] = await Promise.all([
      this.mediaPlaylist(variant.uri),
      audioUri ? this.mediaPlaylist(audioUri) : Promise.resolve(null),
    ]);
    const main = new Stream('main', mainPlaylist);
    this.main = main;
    this.streams = [main];
    this.configurePassthrough(main, audioPlaylist !== null);
    if (audioPlaylist) {
      const audio = new Stream('audio', audioPlaylist);
      audio.fmp4Kind = 'audio';
      const codec = splitCodecs(variant.codecs).audio[0] ?? 'mp4a.40.2';
      audio.fmp4Mime = `audio/mp4; codecs="${codec}"`;
      this.streams.push(audio);
    }

    // Fetch the first segment of each stream before creating SourceBuffers:
    // with TS we only learn the exact codecs by transmuxing, and all
    // SourceBuffers must exist before the first append.
    const first = await Promise.all(this.streams.map((stream) => this.fetchAndProcess(stream, 0)));
    if (this.destroyed) return;

    // Line media time up with playlist time, using the earliest start across
    // streams so no track gets negative timestamps.
    const starts = first.flat().flatMap((o) => (o.startTime === null ? [] : [o.startTime]));
    this.timeOffset = starts.length
      ? Math.min(...starts) - (main.playlist.segments[0]?.start ?? 0)
      : 0;

    await opened;
    if (this.destroyed) return;
    mediaSource.duration = main.playlist.totalDuration;

    for (const output of first.flat()) {
      if (this.queues.has(output.kind)) continue;
      const sourceBuffer = mediaSource.addSourceBuffer(output.mime);
      const queue = new BufferQueue(sourceBuffer);
      this.queues.set(output.kind, queue);
      this.mimes.set(output.kind, output.mime);
      void queue.setTimestampOffset(-this.timeOffset);
    }

    for (const [i, stream] of this.streams.entries()) {
      const outputs = first[i] ?? [];
      stream.feeds = [...new Set(outputs.map((o) => o.kind))];
      await this.appendOutputs(outputs);
      stream.nextIndex = 1;
    }

    this.video.addEventListener('seeking', this.onSeeking);
    this.timer = setInterval(() => this.tick(), 250);
    this.tick();
  }

  /** How fMP4 segments of the main stream map onto SourceBuffers. */
  private configurePassthrough(stream: Stream, separateAudio: boolean): void {
    const { video, audio } = splitCodecs(this.variants[this.current]?.codecs ?? []);
    if (separateAudio || audio.length === 0) {
      stream.fmp4Kind = video.length || !audio.length ? 'video' : 'audio';
      stream.fmp4Mime =
        stream.fmp4Kind === 'video'
          ? `video/mp4; codecs="${(video.length ? video : ['avc1.42E01E']).join(',')}"`
          : `audio/mp4; codecs="${audio.join(',')}"`;
    } else if (video.length === 0) {
      stream.fmp4Kind = 'audio';
      stream.fmp4Mime = `audio/mp4; codecs="${audio.join(',')}"`;
    } else {
      stream.fmp4Kind = 'muxed';
      stream.fmp4Mime = `video/mp4; codecs="${[...video, ...audio].join(',')}"`;
    }
  }

  // ---- Networking ----

  private async fetchText(url: string): Promise<{ text: string; url: string }> {
    const response = await this.net.fetch(url);
    if (!response.ok) throw new HttpError(`Playlist request failed (${response.status}).`);
    // Through the proxy, response.url is the proxy's; resolve against the original.
    const finalUrl = this.net.usesProxyFor(url) || !response.url ? url : response.url;
    return { text: await response.text(), url: finalUrl };
  }

  private mediaPlaylist(uri: string): Promise<MediaPlaylist> {
    let pending = this.playlists.get(uri);
    if (!pending) {
      pending = this.fetchText(uri).then(({ text, url }) => {
        const playlist = parsePlaylist(text, url);
        if (playlist.type !== 'media') throw new Error('Expected a media playlist.');
        if (!playlist.endList) throw new Error('Live streams are not supported.');
        return playlist;
      });
      pending.catch(() => this.playlists.delete(uri));
      this.playlists.set(uri, pending);
    }
    return pending;
  }

  private async fetchBytes(
    url: string,
    range: ByteRange | undefined,
    signal: AbortSignal | undefined,
    measure: boolean,
  ): Promise<Uint8Array> {
    const headers: Record<string, string> = {};
    if (range) headers.range = `bytes=${range.offset}-${range.offset + range.length - 1}`;
    const started = performance.now();
    const response = await this.net.fetch(url, signal ? { headers, signal } : { headers });
    if (!response.ok) throw new HttpError(`Segment request failed (${response.status}).`);
    let bytes = new Uint8Array(await response.arrayBuffer());
    if (measure) this.estimator.sample(bytes.length, performance.now() - started);
    // A server that ignores Range sends the whole resource.
    if (range && response.status === 200 && bytes.length > range.length) {
      bytes = bytes.subarray(range.offset, range.offset + range.length);
    }
    return bytes;
  }

  // ---- Segments ----

  private async fetchAndProcess(
    stream: Stream,
    index: number,
    signal?: AbortSignal,
  ): Promise<Output[]> {
    const segment = stream.playlist.segments[index];
    if (!segment) return [];
    const bytes = await this.fetchBytes(
      segment.uri,
      segment.byteRange,
      signal,
      stream.name === 'main',
    );
    stream.format ??= segment.init ? 'fmp4' : sniffFormat(bytes);

    if (stream.format === 'fmp4') {
      let init: Uint8Array | null = null;
      const initKey = segment.init
        ? `${segment.init.uri}@${segment.init.byteRange?.offset ?? ''}`
        : null;
      if (segment.init && initKey !== stream.lastInitKey) {
        init = await this.fetchBytes(segment.init.uri, segment.init.byteRange, signal, false);
        stream.timescales = readTimescales(init);
        stream.lastInitKey = initKey;
      }
      return [
        {
          kind: stream.fmp4Kind,
          mime: stream.fmp4Mime,
          init,
          data: bytes,
          startTime: stream.timescales ? readStartTime(bytes, stream.timescales) : null,
        },
      ];
    }

    const result = stream.transmuxer.push(bytes, stream.format);
    if (result.tracks.length === 0 && result.unsupported.length > 0) {
      throw new Error(`Unsupported codec in stream: ${result.unsupported.join(', ')}.`);
    }
    return result.tracks.map((track): Output => {
      const output: Output = {
        kind: track.type,
        mime: `${track.type}/mp4; codecs="${track.codec}"`,
        init: track.init,
        data: track.data,
        startTime: track.startTime,
      };
      if (track.width && track.height) {
        output.width = track.width;
        output.height = track.height;
      }
      return output;
    });
  }

  private async appendOutputs(outputs: Output[]): Promise<void> {
    for (const output of outputs) {
      const queue = this.queues.get(output.kind);
      if (!queue) continue; // a track we did not set up a buffer for
      if (output.init) {
        if (this.mimes.get(output.kind) !== output.mime) {
          this.mimes.set(output.kind, output.mime);
          await queue.changeType(output.mime);
        }
        await queue.append(output.init);
      }
      await this.appendWithQuota(queue, output.data);
      if (output.width && output.height)
        this.videoSize = { width: output.width, height: output.height };
    }
  }

  /** On QuotaExceededError, free space behind the playhead, shrink the target, retry once. */
  private async appendWithQuota(queue: BufferQueue, data: Uint8Array): Promise<void> {
    try {
      await queue.append(data);
    } catch (error) {
      if (!(error instanceof DOMException) || error.name !== 'QuotaExceededError') throw error;
      this.bufferTarget = Math.max(10, this.bufferTarget * 0.7);
      const time = this.video.currentTime;
      await Promise.all([...this.queues.values()].map((q) => q.remove(0, Math.max(0, time - 2))));
      await queue.append(data);
    }
  }

  // ---- The loop ----

  /**
   * Seconds buffered ahead for each track this stream feeds. Loading uses the
   * furthest track (a hole in one track must not make us download forever);
   * ABR uses the shortest (that is when playback would stall).
   */
  private aheadOf(stream: Stream, pick: 'min' | 'max'): number {
    const time = this.video.currentTime;
    const values = stream.feeds.map((kind) =>
      bufferedAhead(this.queues.get(kind)?.buffered() ?? [], time),
    );
    if (values.length === 0) return 0;
    return pick === 'min' ? Math.min(...values) : Math.max(...values);
  }

  private tick(): void {
    if (this.destroyed || !this.mediaSource) return;
    const time = this.video.currentTime;

    for (const [kind, queue] of this.queues) {
      if (this.evicting.has(kind)) continue;
      const range = evictionRange(queue.buffered(), time, this.config.backBuffer);
      if (!range) continue;
      this.evicting.add(kind);
      queue
        .remove(range[0], range[1])
        .catch(() => undefined)
        .finally(() => this.evicting.delete(kind));
    }

    this.jumpGap(time);

    const now = performance.now();
    for (const stream of this.streams) {
      if (stream.loading || stream.ended || now < stream.retryAt) continue;
      if (stream.nextIndex >= stream.playlist.segments.length) {
        stream.ended = true;
        continue;
      }
      if (this.aheadOf(stream, 'max') < this.bufferTarget) void this.loadNext(stream);
    }

    const allIdle = [...this.queues.values()].every((q) => q.idle);
    if (this.streams.every((s) => s.ended) && allIdle && this.mediaSource.readyState === 'open') {
      try {
        this.mediaSource.endOfStream();
      } catch {
        // A SourceBuffer started updating in between; try again next tick.
      }
    }
  }

  /**
   * Playback stalls at a hole in the buffer: at the very start when video
   * begins a few milliseconds after zero, or after a seek to a time just
   * before a segment's first frame (the seek then never completes). Skip
   * small holes.
   */
  private jumpGap(time: number): void {
    if (this.video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) return;
    const queues = [...this.queues.values()];
    // Strict check: "nearly buffered" is exactly the case that stalls.
    if (queues.length === 0 || queues.every((q) => isBuffered(q.buffered(), time, 0))) return;
    let target = time;
    for (const queue of queues) {
      const next = queue.buffered().find(([start, end]) => end > time && start > time);
      if (next && next[0] - time < 1) target = Math.max(target, next[0]);
    }
    if (target > time) this.video.currentTime = target + 0.01;
  }

  private async loadNext(stream: Stream): Promise<void> {
    const controller = new AbortController();
    stream.loading = controller;
    const generation = stream.generation;
    try {
      if (stream === this.main) await this.adapt(stream);
      if (generation !== stream.generation) return;
      const index = stream.nextIndex;
      stream.loadingIndex = index;
      const outputs = await this.fetchAndProcess(stream, index, controller.signal);
      if (generation !== stream.generation || this.destroyed) return;
      await this.appendOutputs(outputs);
      if (generation === stream.generation) {
        stream.nextIndex = index + 1;
        stream.failures = 0;
      }
    } catch (error) {
      if (isAbort(error) || this.destroyed || generation !== stream.generation) return;
      stream.failures++;
      if (stream.failures >= this.config.maxRetries) {
        this.fail(error);
        return;
      }
      stream.retryAt = performance.now() + 1000 * stream.failures;
    } finally {
      if (stream.loading === controller) {
        stream.loading = null;
        stream.loadingIndex = null;
      }
    }
    if (!this.destroyed) this.tick();
  }

  private async adapt(main: Stream): Promise<void> {
    if (this.variants.length < 2) return;
    const decision = chooseVariant({
      bandwidths: this.variants.map((v) => v.bandwidth),
      current: this.current,
      estimate: this.estimator.estimate(),
      bufferAhead: this.aheadOf(main, 'min'),
      now: performance.now(),
      lastSwitchAt: this.lastSwitchAt,
    });
    this.abrReason = decision.reason;
    if (decision.index === this.current) return;

    const variant = this.variants[decision.index];
    if (!variant) return;
    const playlist = await this.mediaPlaylist(variant.uri);
    // Continue from where the old rendition's next segment would have started.
    const nextStart = main.playlist.segments[main.nextIndex]?.start ?? main.playlist.totalDuration;
    main.playlist = playlist;
    main.nextIndex = segmentIndexAt(playlist.segments, nextStart + 0.05);
    this.current = decision.index;
    this.configurePassthrough(main, this.streams.length > 1);
    main.transmuxer.resetForDiscontinuity();
    this.lastSwitchAt = performance.now();
    this.switches++;
  }

  private readonly onSeeking = () => {
    const time = this.video.currentTime;
    const flush = ![...this.queues.values()].every((q) => isBuffered(q.buffered(), time));

    for (const stream of this.streams) {
      const ahead = flush ? 0 : this.aheadOf(stream, 'min');
      const nextIndex = segmentIndexAt(stream.playlist.segments, time + ahead);
      stream.ended = false;
      stream.failures = 0;
      stream.retryAt = 0;
      // Inside the buffer, a download of the segment that comes next is still
      // needed: keep it. One still waiting on a quality switch's playlist has
      // not chosen its segment yet and reads nextIndex when it does.
      const keep =
        !flush &&
        stream.loading !== null &&
        (stream.loadingIndex === null || stream.loadingIndex === nextIndex);
      if (!keep) {
        stream.generation++;
        stream.loading?.abort();
        stream.loading = null;
        stream.loadingIndex = null;
        if (flush) stream.transmuxer.resetForDiscontinuity();
      }
      stream.nextIndex = nextIndex;
    }
    if (flush) {
      for (const queue of this.queues.values()) {
        queue.clearPending();
        void queue.remove(0, Infinity).catch(() => undefined);
      }
    }
    this.tick();
  };

  private fail(error: unknown): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    const message = error instanceof Error ? error.message : String(error);
    this.onError?.(message);
  }
}
