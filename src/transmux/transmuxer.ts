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
import { bytesEqual, concatBytes } from './bits.ts';
import {
  NAL_AUD,
  NAL_IDR,
  NAL_PPS,
  NAL_SPS,
  avcDecoderConfig,
  findNalUnits,
  nalType,
  parseSps,
  toLengthPrefixed,
} from './h264.ts';
import { initSegment, mediaSegment, type Sample, type TrackInfo } from './mp4.ts';
import { demuxTs, type Pes } from './ts-demux.ts';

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
  /** An audio PES cut off by the end of the previous segment, waiting for its rest. */
  private heldAudio: Pes | null = null;

  /** After a seek or rendition switch: drop frames until the next keyframe. */
  resetForDiscontinuity(): void {
    this.needKeyframe = true;
    this.heldAudio = null;
  }

  /** When the SourceBuffers are recreated: emit init segments again. */
  forceInit(): void {
    this.emittedVideoConfig = null;
    this.emittedAudioConfig = null;
    this.resetForDiscontinuity();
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
    const audio = this.audioFromPes(this.stitchAudio(demuxed.audio, demuxed.audioContinuation));
    if (audio) tracks.push(audio);
    // No tracks can be legitimate: audio held for the next segment, or video
    // waiting for a keyframe after a seek.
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

    // PES packets do not have to line up with frames. A PES can begin with
    // the tail of the previous frame (even a whole slice), and a start code can
    // straddle two PES packets. So: treat the video as one byte stream, split
    // it into access units at AUD NAL units, and give each access unit the
    // timestamps of the PES in which it starts (H.222.0 §2.4.3.7). Streams
    // without AUDs get one access unit per timestamped PES.
    const stream = concatBytes(pesList.map((pes) => pes.data));
    const pesStarts: number[] = [];
    let total = 0;
    for (const pes of pesList) {
      pesStarts.push(total);
      total += pes.data.length;
    }
    const units = findNalUnits(stream);
    const delimited = units.some(({ nal }) => nalType(nal) === NAL_AUD);

    let pesIndex = -1;
    let current: Frame | null = null;
    for (const { offset, nal } of units) {
      // Which PES does this NAL start in? Did that PES just begin?
      let enteredPes = false;
      while (pesIndex + 1 < pesStarts.length && pesStarts[pesIndex + 1]! <= offset) {
        pesIndex++;
        enteredPes = true;
      }
      const pes = pesList[pesIndex];
      const type = nalType(nal);
      const startsFrame = delimited ? type === NAL_AUD : enteredPes && pes?.pts !== undefined;

      if (startsFrame && pes?.pts !== undefined) {
        const pts = this.unwrap(pes.pts);
        const dts = pes.dts !== undefined ? this.unwrap(pes.dts) : pts;
        current = { nals: [], pts, dts, keyframe: false };
        frames.push(current);
      }
      if (type === NAL_SPS) this.sps = nal;
      else if (type === NAL_PPS) this.pps = nal;
      else if (type !== NAL_AUD && current) {
        // NALs before the segment's first frame start belong to a frame
        // from the previous segment, already sent; they are dropped.
        current.nals.push(nal);
        if (type === NAL_IDR) current.keyframe = true;
      }
    }
    // (An AUD in a PES without a timestamp cannot be timed, so its NALs stay
    // with the previous frame.) Drop frames that ended up with no slices.
    for (let i = frames.length - 1; i >= 0; i--) {
      if (frames[i]!.nals.length === 0) frames.splice(i, 1);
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

  /**
   * Audio PES packets often hold several frames and can run past the end of a
   * segment. Hold back an incomplete last PES and finish it with the next
   * segment's leading bytes, so no frames are lost at segment boundaries.
   */
  private stitchAudio(pesList: Pes[], continuation: Uint8Array): Pes[] {
    const list = [...pesList];
    if (this.heldAudio) {
      const held = this.heldAudio;
      this.heldAudio = null;
      list.unshift({ ...held, data: concatBytes([held.data, continuation]), complete: true });
    }
    const last = list[list.length - 1];
    if (last && !last.complete) {
      this.heldAudio = last;
      list.pop();
    }
    return list;
  }

  /**
   * ADTS frames, like H.264 NAL units, can cross PES boundaries: a PES may
   * begin with the tail of the previous PES's last frame. So parse the
   * concatenated payloads, and time the frames from the first PES timestamp
   * that marks the start of a frame.
   */
  private audioFromPes(pesList: Pes[]): TrackFragment | null {
    const stream = concatBytes(pesList.map((pes) => pes.data));
    const parsed = parseAdts(stream);
    if (!parsed || parsed.frames.length === 0) return null;

    const pesStarts: number[] = [];
    let total = 0;
    for (const pes of pesList) {
      pesStarts.push(total);
      total += pes.data.length;
    }
    const frameTicks = (SAMPLES_PER_AAC_FRAME * TS_CLOCK) / parsed.config.sampleRate;

    let pesIndex = -1;
    for (let k = 0; k < parsed.offsets.length; k++) {
      const offset = parsed.offsets[k]!;
      let entered = false;
      while (pesIndex + 1 < pesStarts.length && pesStarts[pesIndex + 1]! <= offset) {
        pesIndex++;
        entered = true;
      }
      const pts = pesList[pesIndex]?.pts;
      if (entered && pts !== undefined) {
        // The first frame starting in a timestamped PES anchors the timeline.
        const firstPts = this.unwrap(pts) - k * frameTicks;
        return this.audioFragment(parsed.config, parsed.frames, firstPts);
      }
    }
    return null;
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
