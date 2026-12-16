import { describe, expect, it } from 'vitest';
import { readStartTime, readTimescales } from '../../src/transmux/mp4-read.ts';
import { Transmuxer } from '../../src/transmux/transmuxer.ts';
import {
  DemuxError,
  STREAM_TYPE_AAC,
  STREAM_TYPE_H264,
  demuxTs,
} from '../../src/transmux/ts-demux.ts';
import {
  AUD,
  AUDIO_PID,
  PPS,
  VIDEO_PID,
  adtsFrame,
  annexB,
  concat,
  id3Timestamp,
  idrSlice,
  makeSps,
  patPacket,
  pes,
  pmtPacket,
  pSlice,
  tsPackets,
} from '../helpers/synth.ts';

const SPS = makeSps({ profileIdc: 100, levelIdc: 31, widthMbs: 80, heightMbs: 45 }); // 1280x720

interface Frame {
  key: boolean;
  pts: number;
  dts: number;
  big?: boolean;
}

/** A TS segment: PAT, PMT, then interleaved video and audio PES. */
function segment(frames: Frame[], audioPts: number | null, options: { withConfig?: boolean } = {}) {
  const packets: Uint8Array[] = [patPacket()];
  const streams = [{ type: STREAM_TYPE_H264, pid: VIDEO_PID }];
  if (audioPts !== null) streams.push({ type: STREAM_TYPE_AAC, pid: AUDIO_PID });
  packets.push(pmtPacket(streams));

  frames.forEach((frame, i) => {
    const nals: Uint8Array[] = [AUD];
    if (frame.key && options.withConfig !== false) nals.push(SPS, PPS);
    const slice = frame.key ? idrSlice(i) : pSlice(i);
    // A big frame spans several TS packets.
    nals.push(frame.big ? concat([slice, new Uint8Array(1000).fill(0x55)]) : slice);
    packets.push(...tsPackets(VIDEO_PID, pes(0xe0, annexB(nals), frame.pts, frame.dts)));
  });
  if (audioPts !== null) {
    const adts = concat([adtsFrame([1, 1]), adtsFrame([2, 2]), adtsFrame([3, 3])]);
    packets.push(...tsPackets(AUDIO_PID, pes(0xc0, adts, audioPts)));
  }
  return concat(packets);
}

// 30 fps with B-frame style reordering: PTS runs ahead of DTS.
const GOP: Frame[] = [
  { key: true, dts: 900_000, pts: 906_000, big: true },
  { key: false, dts: 903_000, pts: 912_000 },
  { key: false, dts: 906_000, pts: 909_000 },
];

describe('demuxTs', () => {
  it('finds the streams through PAT and PMT and reassembles PES across packets', () => {
    const demuxed = demuxTs(segment(GOP, 899_000));
    expect(demuxed.video.map((p) => [p.pts, p.dts])).toEqual(GOP.map((f) => [f.pts, f.dts]));
    expect(demuxed.video[0]!.data.length).toBeGreaterThan(1000);
    expect(demuxed.audio).toHaveLength(1);
    expect(demuxed.audio[0]?.pts).toBe(899_000);
    expect(demuxed.unsupported).toEqual([]);
  });

  it('reads 33-bit timestamps', () => {
    const big = 2 ** 33 - 3000;
    const demuxed = demuxTs(segment([{ key: true, pts: big, dts: big }], null));
    expect(demuxed.video[0]?.pts).toBe(big);
  });

  it('reports codecs it cannot play', () => {
    const data = concat([patPacket(), pmtPacket([{ type: 0x24, pid: VIDEO_PID }])]);
    expect(demuxTs(data).unsupported).toEqual(['HEVC video']);
  });

  it('rejects data that is not a transport stream', () => {
    expect(() => demuxTs(new Uint8Array(400).fill(1))).toThrow(DemuxError);
  });
});

describe('Transmuxer', () => {
  it('turns a TS segment into a video and an audio fMP4 fragment, with init segments', () => {
    const tx = new Transmuxer();
    const { tracks } = tx.push(segment(GOP, 899_000), 'ts');
    expect(tracks.map((t) => t.type)).toEqual(['video', 'audio']);

    const [video, audio] = tracks;
    expect(video).toMatchObject({ codec: 'avc1.64001f', width: 1280, height: 720 });
    expect(video?.startTime).toBeCloseTo(906_000 / 90_000);
    expect(video?.endTime).toBeCloseTo((912_000 + 3000) / 90_000);
    expect(video?.init).not.toBeNull();
    expect(readTimescales(video!.init!)).toEqual(new Map([[1, 90000]]));
    expect(readStartTime(video!.data, new Map([[1, 90000]]))).toBeCloseTo(10); // first DTS

    expect(audio).toMatchObject({ codec: 'mp4a.40.2' });
    expect(audio?.startTime).toBeCloseTo(899_000 / 90_000);
    expect(audio?.endTime).toBeCloseTo(899_000 / 90_000 + (3 * 1024) / 44100);
    expect(readStartTime(audio!.data, new Map([[2, 44100]]))).toBeCloseTo(899_000 / 90_000, 3);
  });

  it('only emits init segments again when the decoder configuration changes', () => {
    const tx = new Transmuxer();
    tx.push(segment(GOP, 899_000), 'ts');
    const next = GOP.map((f) => ({ ...f, pts: f.pts + 9000, dts: f.dts + 9000 }));
    const second = tx.push(segment(next, 908_000), 'ts');
    expect(second.tracks.map((t) => t.init)).toEqual([null, null]);

    tx.forceInit();
    const third = tx.push(segment(next, 908_000), 'ts');
    expect(third.tracks.every((t) => t.init !== null)).toBe(true);
  });

  it('drops frames before the first keyframe after a discontinuity', () => {
    const tx = new Transmuxer();
    const frames: Frame[] = [
      { key: false, pts: 0, dts: 0 },
      { key: true, pts: 3000, dts: 3000 },
      { key: false, pts: 6000, dts: 6000 },
    ];
    const { tracks } = tx.push(segment(frames, null), 'ts');
    expect(tracks[0]?.startTime).toBeCloseTo(3000 / 90_000);
  });

  it('uses parameter sets from an earlier segment when a segment has none', () => {
    const tx = new Transmuxer();
    tx.push(segment(GOP, null), 'ts');
    const { tracks } = tx.push(segment(GOP, null, { withConfig: false }), 'ts');
    expect(tracks[0]?.type).toBe('video');
  });

  it('transmuxes packed ADTS audio using the ID3 timestamp', () => {
    const tx = new Transmuxer();
    const data = concat([id3Timestamp(900_000), adtsFrame([1]), adtsFrame([2])]);
    const { tracks } = tx.push(data, 'aac');
    expect(tracks).toHaveLength(1);
    expect(tracks[0]).toMatchObject({ type: 'audio', codec: 'mp4a.40.2', startTime: 10 });
    expect(tracks[0]?.endTime).toBeCloseTo(10 + 2048 / 44100);
  });

  it('keeps timestamps continuous across the 33-bit wrap', () => {
    const tx = new Transmuxer();
    const nearWrap = 2 ** 33 - 3000;
    tx.push(segment([{ key: true, pts: nearWrap, dts: nearWrap }], null), 'ts');
    const { tracks } = tx.push(segment([{ key: true, pts: 3000, dts: 3000 }], null), 'ts');
    expect(tracks[0]?.startTime).toBeCloseTo((2 ** 33 + 3000) / 90_000);
  });
});
