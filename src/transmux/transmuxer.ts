/**
 * Turns HLS segments that MSE cannot take (MPEG-TS, and packed ADTS audio)
 * into fragmented MP4, one stream per track. Timestamps stay on the media's own
 * clock; the player maps that onto the playlist timeline with timestampOffset.
 */
import {
  SAMPLES_PER_AAC_FRAME,
  audioSpecificConfig,
  parseAdts,
  readPackedAudioHeader,
  type AacConfig,
} from './aac.ts';
import { bytesEqual } from './bits.ts';
import {
  NAL_AUD,
  NAL_IDR,
  NAL_PPS,
  NAL_SPS,
  avcDecoderConfig,
  nalType,
  parseSps,
  splitAnnexB,
  toLengthPrefixed,
} from './h264.ts';
import { initSegment, mediaSegment, type Sample, type TrackInfo } from './mp4.ts';
import { DemuxError, demuxTs, type Pes } from './ts-demux.ts';

export type SegmentFormat = 'ts' | 'aac';

export interface TrackFragment {
  type: 'video' | 'audio';
  /** RFC 6381 codec string for `addSourceBuffer`. */
  codec: string;
  /** A new init segment, present when the decoder configuration changed. */
  init: Uint8Array | null;
  /** `moof` + `mdat`. */
  data: Uint8Array;
  /** Presentation start and end on the media clock, in seconds. */
  startTime: number;
  endTime: number;
  width?: number;
  height?: number;
}

export interface TransmuxResult {
  tracks: TrackFragment[];
  unsupported: string[];
}

const TS_CLOCK = 90_000;
const WRAP = 2 ** 33;
const VIDEO_TRACK_ID = 1;
const AUDIO_TRACK_ID = 2;

export class Transmuxer {
  private sequence = 1;
  private ptsReference: number | null = null;
  private needKeyframe = true;
  private lastVideoDuration = 3000; // one frame at 30 fps
  private sps: Uint8Array | null = null;
  private pps: Uint8Array | null = null;
  private emittedVideoConfig: Uint8Array | null = null;
  private emittedAudioConfig: Uint8Array | null = null;

  /** After a seek or rendition switch: drop frames until the next keyframe. */
  resetForDiscontinuity(): void {
    this.needKeyframe = true;
  }

  /** When the SourceBuffers are recreated: emit init segments again. */
  forceInit(): void {
    this.emittedVideoConfig = null;
    this.emittedAudioConfig = null;
    this.needKeyframe = true;
  }

  push(data: Uint8Array, format: SegmentFormat): TransmuxResult {
    const tracks: TrackFragment[] = [];
    if (format === 'aac') {
      const { pts, payloadOffset } = readPackedAudioHeader(data);
      const audio = this.audioFromAdts(data.subarray(payloadOffset), pts ?? 0);
      if (audio) tracks.push(audio);
      return { tracks, unsupported: [] };
    }

    const demuxed = demuxTs(data);
    const video = this.videoFragment(demuxed.video);
    if (video) tracks.push(video);
    const audio = this.audioFromPes(demuxed.audio);
    if (audio) tracks.push(audio);
    if (
      tracks.length === 0 &&
      demuxed.unsupported.length === 0 &&
      demuxed.video.length + demuxed.audio.length > 0
    ) {
      throw new DemuxError('Segment had no playable samples.');
    }
    return { tracks, unsupported: demuxed.unsupported };
  }

  /** Keeps timestamps continuous across the 33-bit wrap. */
  private unwrap(ts: number): number {
    if (this.ptsReference === null) this.ptsReference = ts;
    let value = ts;
    while (value - this.ptsReference > WRAP / 2) value -= WRAP;
    while (this.ptsReference - value > WRAP / 2) value += WRAP;
    return value;
  }

  private videoFragment(pesList: Pes[]): TrackFragment | null {
    interface Frame {
      nals: Uint8Array[];
      pts: number;
      dts: number;
      keyframe: boolean;
    }
    const frames: Frame[] = [];

    for (const pes of pesList) {
      const nals: Uint8Array[] = [];
      let keyframe = false;
      for (const nal of splitAnnexB(pes.data)) {
        const type = nalType(nal);
        if (type === NAL_SPS) this.sps = nal;
        else if (type === NAL_PPS) this.pps = nal;
        else if (type !== NAL_AUD) {
          nals.push(nal);
          if (type === NAL_IDR) keyframe = true;
        }
      }
      if (nals.length === 0) continue;

      const previous = frames[frames.length - 1];
      if (pes.pts === undefined) {
        // No timestamp: the rest of the previous access unit.
        if (previous) previous.nals.push(...nals);
        continue;
      }
      const pts = this.unwrap(pes.pts);
      const dts = pes.dts !== undefined ? this.unwrap(pes.dts) : pts;
      frames.push({ nals, pts, dts, keyframe });
    }

    if (this.needKeyframe) {
      const firstKey = frames.findIndex((f) => f.keyframe);
      if (firstKey === -1) return null;
      frames.splice(0, firstKey);
      this.needKeyframe = false;
    }
    if (frames.length === 0 || !this.sps || !this.pps) return null;

    const info = parseSps(this.sps);
    const avcC = avcDecoderConfig(this.sps, this.pps);
    const track: TrackInfo = {
      type: 'video',
      id: VIDEO_TRACK_ID,
      timescale: TS_CLOCK,
      width: info.width,
      height: info.height,
      avcC,
    };

    const samples: Sample[] = frames.map((frame, i) => {
      const next = frames[i + 1];
      const duration = next ? next.dts - frame.dts : this.lastVideoDuration;
      if (next && duration > 0) this.lastVideoDuration = duration;
      return {
        data: toLengthPrefixed(frame.nals),
        duration: Math.max(duration, 1),
        compositionOffset: Math.max(frame.pts - frame.dts, 0),
        keyframe: frame.keyframe,
      };
    });

    let start = Infinity;
    let end = -Infinity;
    frames.forEach((frame, i) => {
      start = Math.min(start, frame.pts);
      end = Math.max(end, frame.pts + (samples[i]?.duration ?? 0));
    });

    const init = bytesEqual(avcC, this.emittedVideoConfig) ? null : initSegment(track);
    if (init) this.emittedVideoConfig = avcC;
    return {
      type: 'video',
      codec: info.codec,
      init,
      data: mediaSegment(this.sequence++, track, frames[0]!.dts, samples),
      startTime: start / TS_CLOCK,
      endTime: end / TS_CLOCK,
      width: info.width,
      height: info.height,
    };
  }

  private audioFromPes(pesList: Pes[]): TrackFragment | null {
    let config: AacConfig | null = null;
    const frames: Uint8Array[] = [];
    let firstPts: number | null = null;

    for (const pes of pesList) {
      const parsed = parseAdts(pes.data);
      if (!parsed) continue;
      config ??= parsed.config;
      if (firstPts === null && pes.pts !== undefined) {
        // Frames before the first timestamp would be mistimed; there rarely are any.
        firstPts = this.unwrap(pes.pts);
        frames.length = 0;
      }
      frames.push(...parsed.frames);
    }
    if (!config || firstPts === null || frames.length === 0) return null;
    return this.audioFragment(config, frames, firstPts);
  }

  private audioFromAdts(data: Uint8Array, pts: number): TrackFragment | null {
    const parsed = parseAdts(data);
    if (!parsed || parsed.frames.length === 0) return null;
    return this.audioFragment(parsed.config, parsed.frames, this.unwrap(pts));
  }

  private audioFragment(config: AacConfig, frames: Uint8Array[], firstPts: number): TrackFragment {
    const asc = audioSpecificConfig(config);
    const track: TrackInfo = {
      type: 'audio',
      id: AUDIO_TRACK_ID,
      timescale: config.sampleRate,
      sampleRate: config.sampleRate,
      channels: config.channels,
      config: asc,
    };
    const samples: Sample[] = frames.map((data) => ({
      data,
      duration: SAMPLES_PER_AAC_FRAME,
      compositionOffset: 0,
      keyframe: true,
    }));
    const start = firstPts / TS_CLOCK;
    const baseDecodeTime = Math.round(start * config.sampleRate);

    const init = bytesEqual(asc, this.emittedAudioConfig) ? null : initSegment(track);
    if (init) this.emittedAudioConfig = asc;
    return {
      type: 'audio',
      codec: `mp4a.40.${config.objectType}`,
      init,
      data: mediaSegment(this.sequence++, track, baseDecodeTime, samples),
      startTime: start,
      endTime: start + (frames.length * SAMPLES_PER_AAC_FRAME) / config.sampleRate,
    };
  }
}
