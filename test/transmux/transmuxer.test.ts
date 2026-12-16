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

  it('keeps NAL data that continues into the next PES, and start codes split across PES', () => {
    // Frame 0's IDR slice is cut in two: its tail starts the second PES.
    // Frame 1's start code is split: "00 00" ends PES 2, "01" begins PES 3.
    const slice = concat([idrSlice(0), new Uint8Array(400).fill(0x77)]);
    const frame0 = annexB([AUD, SPS, PPS, slice]);
    const cut = frame0.length - 150;
    const frame1 = annexB([AUD, pSlice(1)], false); // 00 00 01 09 ...
    const packets = [
      patPacket(),
      pmtPacket([{ type: STREAM_TYPE_H264, pid: VIDEO_PID }]),
      ...tsPackets(VIDEO_PID, pes(0xe0, frame0.subarray(0, cut), 900_000, 900_000)),
      ...tsPackets(VIDEO_PID, pes(0xe0, concat([frame0.subarray(cut), frame1.subarray(0, 2)]))),
      ...tsPackets(VIDEO_PID, pes(0xe0, frame1.subarray(2), 903_000, 903_000)),
    ];
    const { tracks } = new Transmuxer().push(concat(packets), 'ts');
    const data = tracks[0]!.data;
    // The whole slice is in mdat, and both frames survived.
    expect(Buffer.from(data).includes(Buffer.from(slice))).toBe(true);
    expect(tracks[0]!.endTime - tracks[0]!.startTime).toBeCloseTo(6000 / 90_000);
  });

  it('gives slices before the AUD in a PES to the previous frame', () => {
    // As in Apple's bipbop streams: PES 2 starts with frame 0's last slice,
    // then frame 1's AUD. PES 2's timestamps belong to frame 1.
    const tail = concat([pSlice(9), new Uint8Array(50).fill(0x33)]);
    const packets = [
      patPacket(),
      pmtPacket([{ type: STREAM_TYPE_H264, pid: VIDEO_PID }]),
      ...tsPackets(VIDEO_PID, pes(0xe0, annexB([AUD, SPS, PPS, idrSlice(5)]), 900_000, 900_000)),
      ...tsPackets(VIDEO_PID, pes(0xe0, annexB([tail, AUD, pSlice(1)]), 903_000, 903_000)),
      ...tsPackets(VIDEO_PID, pes(0xe0, annexB([AUD, pSlice(2)]), 906_000, 906_000)),
    ];
    const video = new Transmuxer().push(concat(packets), 'ts').tracks[0]!;
    const mdat = Buffer.from(video.data);
    // Frame 0 = IDR slice + tail; the tail comes right after the IDR slice.
    const idr = Buffer.from(idrSlice(5));
    const at = mdat.indexOf(idr, mdat.indexOf('mdat'));
    expect(at).toBeGreaterThan(0);
    expect(mdat.readUInt32BE(at + idr.length)).toBe(tail.length);
    expect(video.startTime).toBeCloseTo(10);
    expect(video.endTime).toBeCloseTo(909_000 / 90_000);
  });

  it('finishes an audio PES that runs into the next segment', () => {
    // One audio PES of four 107-byte ADTS frames (three TS packets), cut after the first packet.
    const frames = [1, 2, 3, 4].map((n) => adtsFrame(new Array<number>(100).fill(n)));
    const packets = tsPackets(AUDIO_PID, pes(0xc0, concat(frames), 900_000, undefined, true));
    const header = [patPacket(), pmtPacket([{ type: STREAM_TYPE_AAC, pid: AUDIO_PID }])];
    // Split the PES payload across segments at a packet boundary.
    const all = concat(packets);
    const cut = 188;
    const first = concat([...header, all.subarray(0, cut)]);
    const second = concat([...header, all.subarray(cut)]);
    // Make the continuation packet not start a unit.
    second[2 * 188 + 1]! &= ~0x40;

    const tx = new Transmuxer();
    expect(tx.push(first, 'ts').tracks).toEqual([]); // held back, incomplete
    const audio = tx.push(second, 'ts').tracks[0]!;
    expect(audio.startTime).toBeCloseTo(10);
    expect(audio.endTime).toBeCloseTo(10 + (4 * 1024) / 44100);
  });

  it('keeps ADTS frames that cross a PES boundary', () => {
    // Three frames; the second is split between two PES packets, as in
    // Apple's bipbop streams. Only PES 1 and 2 are timestamped.
    const audio = concat([
      adtsFrame([1, 1, 1, 1]),
      adtsFrame([2, 2, 2, 2]),
      adtsFrame([3, 3, 3, 3]),
    ]);
    const cut = 11 + 5; // inside the second frame
    const packets = [
      patPacket(),
      pmtPacket([{ type: STREAM_TYPE_AAC, pid: AUDIO_PID }]),
      ...tsPackets(AUDIO_PID, pes(0xc0, audio.subarray(0, cut), 900_000)),
      ...tsPackets(AUDIO_PID, pes(0xc0, audio.subarray(cut), 900_000 + 2 * 2090)),
    ];
    const track = new Transmuxer().push(concat(packets), 'ts').tracks[0]!;
    expect(track.startTime).toBeCloseTo(10);
    expect(track.endTime).toBeCloseTo(10 + (3 * 1024) / 44100);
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
