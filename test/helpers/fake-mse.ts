/**
 * Fakes for testing the player without a browser: a MediaSource and
 * SourceBuffers that work out buffered ranges from the fMP4 they are given, a
 * video element whose clock the test moves, and a network that serves
 * synthetic HLS streams at a chosen speed.
 *
 * Install with `installFakeMse()` before creating an HlsPlayer; it stubs the
 * globals the player touches (MediaSource, HTMLMediaElement, URL.createObjectURL).
 */
import { vi } from 'vitest';
import { Net } from '../../src/net/net.ts';
import { readStartTime, readTimescales } from '../../src/transmux/mp4-read.ts';
import { initSegment, mediaSegment, type TrackInfo } from '../../src/transmux/mp4.ts';

type Range = [number, number];

function hasBox(data: Uint8Array, type: string): boolean {
  const codes = [...type].map((c) => c.charCodeAt(0));
  for (let i = 4; i + 4 <= data.length && i < 64; i++) {
    if (codes.every((code, j) => data[i + j] === code)) return true;
  }
  return false;
}

/** Duration of a one-sample fragment, from its `trun` box, in timescale units. */
function fragmentDuration(data: Uint8Array): number {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  for (let i = 4; i + 4 <= data.length; i++) {
    if (data[i] === 0x74 && data[i + 1] === 0x72 && data[i + 2] === 0x75 && data[i + 3] === 0x6e) {
      // type at i; then version/flags (4), sample_count (4), data_offset (4), first duration.
      return view.getUint32(i + 16);
    }
  }
  throw new Error('fake SourceBuffer: no trun box');
}

/** Adds [start, end) to sorted ranges, merging overlaps and touching ranges. */
function addRange(ranges: Range[], start: number, end: number): Range[] {
  const all = [...ranges, [start, end] as Range].sort((a, b) => a[0] - b[0]);
  const out: Range[] = [];
  for (const range of all) {
    const last = out[out.length - 1];
    if (last && range[0] <= last[1] + 1e-6) last[1] = Math.max(last[1], range[1]);
    else out.push([range[0], range[1]]);
  }
  return out;
}

function removeRange(ranges: Range[], start: number, end: number): Range[] {
  const out: Range[] = [];
  for (const [s, e] of ranges) {
    if (e <= start || s >= end) out.push([s, e]);
    else {
      if (s < start) out.push([s, start]);
      if (e > end) out.push([end, e]);
    }
  }
  return out;
}

function timeRanges(ranges: Range[]): TimeRanges {
  return {
    length: ranges.length,
    start: (i: number) => ranges[i]![0],
    end: (i: number) => ranges[i]![1],
  };
}

export type AppendHook = (buffer: FakeSourceBuffer, data: Uint8Array) => 'ok' | 'quota' | 'decode';

export class FakeSourceBuffer extends EventTarget {
  readonly mime: string;
  updating = false;
  timestampOffset = 0;
  ranges: Range[] = [];
  /** Every operation, for assertions: 'init', 'media@<start>', 'remove <a>-<b>', 'changeType <mime>'. */
  readonly log: string[] = [];
  private timescales = new Map<number, number>();
  private readonly owner: FakeMediaSource;

  constructor(owner: FakeMediaSource, mime: string) {
    super();
    this.owner = owner;
    this.mime = mime;
  }

  get buffered(): TimeRanges {
    return timeRanges(this.ranges);
  }

  appendBuffer(data: BufferSource): void {
    if (this.updating) throw new DOMException('Already updating', 'InvalidStateError');
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data as ArrayBuffer);
    const verdict = this.owner.onAppend?.(this, bytes) ?? 'ok';
    if (verdict === 'quota') throw new DOMException('Full', 'QuotaExceededError');
    this.owner.reopen();
    this.updating = true;
    setTimeout(() => {
      this.updating = false;
      if (verdict === 'decode') {
        this.log.push('decode-error');
        this.dispatchEvent(new Event('error'));
      } else if (hasBox(bytes, 'moov')) {
        this.timescales = readTimescales(bytes);
        this.log.push('init');
      } else {
        const start = readStartTime(bytes, this.timescales);
        if (start === null) throw new Error('fake SourceBuffer: media before init');
        const timescale = [...this.timescales.values()][0] ?? 1;
        const at = start + this.timestampOffset;
        this.ranges = addRange(this.ranges, at, at + fragmentDuration(bytes) / timescale);
        this.log.push(`media@${round(at)}`);
      }
      this.dispatchEvent(new Event('updateend'));
    }, 0);
  }

  remove(start: number, end: number): void {
    if (this.updating) throw new DOMException('Already updating', 'InvalidStateError');
    this.owner.reopen();
    this.updating = true;
    setTimeout(() => {
      this.updating = false;
      this.ranges = removeRange(this.ranges, start, end);
      this.log.push(`remove ${round(start)}-${end === Infinity ? 'end' : round(end)}`);
      this.dispatchEvent(new Event('updateend'));
    }, 0);
  }

  changeType(mime: string): void {
    this.log.push(`changeType ${mime}`);
  }

  /** Seconds buffered, summed over ranges. */
  get bufferedSeconds(): number {
    return this.ranges.reduce((sum, [s, e]) => sum + e - s, 0);
  }
}

const round = (n: number) => Math.round(n * 1000) / 1000;

export class FakeMediaSource extends EventTarget {
  static supported: (mime: string) => boolean = () => true;
  static instances: FakeMediaSource[] = [];
  static isTypeSupported(mime: string): boolean {
    return FakeMediaSource.supported(mime);
  }

  readyState: 'closed' | 'open' | 'ended' = 'closed';
  duration = NaN;
  readonly sourceBuffers: FakeSourceBuffer[] = [];
  endOfStreamCalls = 0;
  onAppend: AppendHook | null = null;

  constructor() {
    super();
    FakeMediaSource.instances.push(this);
  }

  /** Called when the object URL is attached to the element. */
  open(): void {
    setTimeout(() => {
      this.readyState = 'open';
      this.dispatchEvent(new Event('sourceopen'));
    }, 0);
  }

  /** Appending or removing after endOfStream() reopens the source (MSE spec). */
  reopen(): void {
    if (this.readyState === 'ended') this.readyState = 'open';
  }

  addSourceBuffer(mime: string): FakeSourceBuffer {
    if (this.readyState !== 'open') throw new DOMException('Not open', 'InvalidStateError');
    const buffer = new FakeSourceBuffer(this, mime);
    this.sourceBuffers.push(buffer);
    return buffer;
  }

  endOfStream(): void {
    if (this.sourceBuffers.some((b) => b.updating)) {
      throw new DOMException('Updating', 'InvalidStateError');
    }
    this.readyState = 'ended';
    this.endOfStreamCalls++;
  }
}

/** The parts of a video element the player uses. Time only moves when the test moves it. */
export class FakeVideo extends EventTarget {
  readyState = 4; // HAVE_ENOUGH_DATA unless a test says otherwise
  seeks: number[] = [];
  private time = 0;
  private srcValue = '';

  get currentTime(): number {
    return this.time;
  }

  /** A seek: fires `seeking`, as a real element does. */
  set currentTime(value: number) {
    this.time = value;
    this.seeks.push(value);
    this.dispatchEvent(new Event('seeking'));
  }

  /** Playback moving the clock forward: no `seeking` event. */
  play(to: number): void {
    this.time = to;
  }

  get src(): string {
    return this.srcValue;
  }

  set src(value: string) {
    this.srcValue = value;
    const source = objectUrls.get(value);
    source?.open();
  }

  removeAttribute(name: string): void {
    if (name === 'src') this.srcValue = '';
  }

  load(): void {}

  getVideoPlaybackQuality(): { droppedVideoFrames: number; totalVideoFrames: number } {
    return { droppedVideoFrames: 0, totalVideoFrames: 0 };
  }

  asElement(): HTMLVideoElement {
    // The player only uses the members above.
    return this as unknown as HTMLVideoElement;
  }
}

const objectUrls = new Map<string, FakeMediaSource>();

export function installFakeMse(): void {
  FakeMediaSource.instances = [];
  FakeMediaSource.supported = () => true;
  objectUrls.clear();
  let next = 0;
  vi.stubGlobal('MediaSource', FakeMediaSource);
  vi.stubGlobal('HTMLMediaElement', { HAVE_FUTURE_DATA: 3, HAVE_ENOUGH_DATA: 4 });
  vi.spyOn(URL, 'createObjectURL').mockImplementation((object) => {
    const url = `blob:fake/${next++}`;
    objectUrls.set(url, object as unknown as FakeMediaSource);
    return url;
  });
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
}

// ---- Synthetic streams ----

export const VIDEO_TRACK: TrackInfo = {
  type: 'video',
  id: 1,
  timescale: 90000,
  width: 1280,
  height: 720,
  avcC: new Uint8Array([1, 0x64, 0, 0x1f, 0xff, 0xe1, 0, 1, 0x67, 1, 0, 1, 0x68]),
};

export const AUDIO_TRACK: TrackInfo = {
  type: 'audio',
  id: 2,
  timescale: 48000,
  sampleRate: 48000,
  channels: 2,
  config: new Uint8Array([0x11, 0x90]),
};

export interface RenditionSpec {
  bandwidth: number;
  codecs?: string;
  height?: number;
}

export interface StreamSpec {
  renditions: RenditionSpec[];
  segmentDuration: number;
  segmentCount: number;
  /** Media time of the first frame, in seconds (TS-style streams rarely start at 0). */
  mediaStart?: number;
  /** A separate audio playlist. */
  separateAudio?: boolean;
  /** Leave out #EXT-X-ENDLIST. */
  live?: boolean;
  /** Media sequence number of the first segment. */
  firstSequence?: number;
}

export const BASE = 'https://cdn.test/stream/';

/**
 * Builds a master playlist, media playlists, init segments and fragments for
 * the spec, keyed by URL. Each fragment carries one sample sized like a real
 * segment at that bandwidth, so throughput measurement behaves.
 */
export function buildStream(spec: StreamSpec): Map<string, string | Uint8Array> {
  const files = new Map<string, string | Uint8Array>();
  const mediaStart = spec.mediaStart ?? 0;
  const first = spec.firstSequence ?? 0;
  const master: string[] = ['#EXTM3U', '#EXT-X-VERSION:7'];
  if (spec.separateAudio) {
    master.push(
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",DEFAULT=YES,AUTOSELECT=YES,URI="audio/index.m3u8"',
    );
  }

  const mediaPlaylist = () => {
    const lines = [
      '#EXTM3U',
      '#EXT-X-VERSION:7',
      `#EXT-X-TARGETDURATION:${Math.ceil(spec.segmentDuration)}`,
      `#EXT-X-MEDIA-SEQUENCE:${first}`,
      ...(spec.live ? [] : ['#EXT-X-PLAYLIST-TYPE:VOD']),
      '#EXT-X-MAP:URI="init.mp4"',
    ];
    for (let i = 0; i < spec.segmentCount; i++) {
      lines.push(`#EXTINF:${spec.segmentDuration.toFixed(3)},`, `${first + i}.m4s`);
    }
    if (!spec.live) lines.push('#EXT-X-ENDLIST');
    return lines.join('\n');
  };

  const addSegments = (dir: string, track: TrackInfo, bandwidth: number) => {
    files.set(`${BASE}${dir}/init.mp4`, initSegment(track));
    const bytes = Math.max(20_000, Math.round((bandwidth * spec.segmentDuration) / 8));
    for (let i = 0; i < spec.segmentCount; i++) {
      const seconds = mediaStart + (first + i) * spec.segmentDuration;
      files.set(
        `${BASE}${dir}/${first + i}.m4s`,
        mediaSegment(first + i + 1, track, Math.round(seconds * track.timescale), [
          {
            data: new Uint8Array(bytes),
            duration: Math.round(spec.segmentDuration * track.timescale),
            compositionOffset: 0,
            keyframe: true,
          },
        ]),
      );
    }
  };

  spec.renditions.forEach((rendition, i) => {
    const codecs = rendition.codecs ?? (spec.separateAudio ? 'avc1.64001f' : 'avc1.64001f');
    const height = rendition.height ?? 360 * (i + 1);
    master.push(
      `#EXT-X-STREAM-INF:BANDWIDTH=${rendition.bandwidth},CODECS="${codecs}",RESOLUTION=${Math.round((height * 16) / 9)}x${height}${spec.separateAudio ? ',AUDIO="aud"' : ''}`,
      `v${i}/index.m3u8`,
    );
    files.set(`${BASE}v${i}/index.m3u8`, mediaPlaylist());
    addSegments(`v${i}`, VIDEO_TRACK, rendition.bandwidth);
  });

  if (spec.separateAudio) {
    files.set(`${BASE}audio/index.m3u8`, mediaPlaylist());
    addSegments('audio', AUDIO_TRACK, 128_000);
  }
  files.set(`${BASE}master.m3u8`, master.join('\n'));
  return files;
}

export interface FakeNetwork {
  net: Net;
  /** URLs requested, in order. */
  requests: string[];
  /** Bits per second used to delay responses; Infinity means instant. */
  bandwidth: number;
  /** Return a status to fail a request, or null to serve it. */
  failWith: ((url: string) => number | null) | null;
  files: Map<string, string | Uint8Array>;
}

/** Serves `files`, taking bytes × 8 / bandwidth to answer (on fake timers). */
export function fakeNetwork(files: Map<string, string | Uint8Array>): FakeNetwork {
  const network: FakeNetwork = {
    net: undefined as unknown as Net,
    requests: [],
    bandwidth: Infinity,
    failWith: null,
    files,
  };
  const fetchImpl = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    network.requests.push(url);
    const signal = init?.signal ?? null;
    return new Promise((resolve, reject) => {
      const status = network.failWith?.(url) ?? null;
      const body = network.files.get(url);
      const size = typeof body === 'string' ? body.length : (body?.length ?? 0);
      const delay = Number.isFinite(network.bandwidth) ? (size * 8 * 1000) / network.bandwidth : 0;
      const abort = () => {
        clearTimeout(timer);
        reject(new DOMException('Aborted', 'AbortError'));
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', abort);
        if (status !== null) resolve(new Response('', { status }));
        else if (body === undefined) resolve(new Response('', { status: 404 }));
        else resolve(new Response(typeof body === 'string' ? body : body.slice(), { status: 200 }));
      }, delay);
      if (signal?.aborted) abort();
      signal?.addEventListener('abort', abort, { once: true });
    });
  };
  network.net = new Net({ proxyBase: null, fetch: fetchImpl as typeof fetch });
  return network;
}
