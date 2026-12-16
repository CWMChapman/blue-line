import { describe, expect, it } from 'vitest';
import { audioSpecificConfig, parseAdts, readPackedAudioHeader } from '../../src/transmux/aac.ts';
import { BitReader } from '../../src/transmux/bits.ts';
import {
  avcDecoderConfig,
  parseSps,
  splitAnnexB,
  toLengthPrefixed,
  unescapeRbsp,
} from '../../src/transmux/h264.ts';
import {
  BitWriter,
  PPS,
  adtsFrame,
  annexB,
  concat,
  id3Timestamp,
  makeSps,
} from '../helpers/synth.ts';

describe('BitReader', () => {
  it('reads fixed-width fields and Exp-Golomb codes', () => {
    const data = new BitWriter()
      .u(3, 5)
      .ue(0)
      .ue(1)
      .ue(2)
      .ue(7)
      .se(1)
      .se(-1)
      .se(3)
      .u(16, 0xbeef)
      .bytes();
    const r = new BitReader(data);
    expect([r.u(3), r.ue(), r.ue(), r.ue(), r.ue(), r.se(), r.se(), r.se(), r.u(16)]).toEqual([
      5, 0, 1, 2, 7, 1, -1, 3, 0xbeef,
    ]);
  });

  it('throws when reading past the end', () => {
    expect(() => new BitReader(new Uint8Array([0xff])).u(9)).toThrow(RangeError);
  });
});

describe('H.264', () => {
  it('splits Annex B streams with 3- and 4-byte start codes', () => {
    const a = new Uint8Array([0x09, 0xf0]);
    const b = new Uint8Array([0x67, 1, 2, 3]);
    const c = new Uint8Array([0x65, 9, 0, 8]); // contains a zero byte that is not a start code
    const stream = concat([annexB([a], true), annexB([b], false), annexB([c], true)]);
    expect(splitAnnexB(stream)).toEqual([a, b, c]);
  });

  it('removes emulation prevention bytes', () => {
    expect(unescapeRbsp(new Uint8Array([1, 0, 0, 3, 1, 0, 0, 3, 0, 0, 3]))).toEqual(
      new Uint8Array([1, 0, 0, 1, 0, 0, 0, 0]),
    );
  });

  it('reads size and codec from a baseline SPS with cropping (640x360)', () => {
    const sps = parseSps(
      makeSps({ profileIdc: 66, levelIdc: 30, widthMbs: 40, heightMbs: 23, cropBottom: 4 }),
    );
    expect(sps).toEqual({
      profileIdc: 66,
      constraintFlags: 0,
      levelIdc: 30,
      width: 640,
      height: 360,
      codec: 'avc1.42001e',
    });
  });

  it('reads a High profile SPS (1920x1080)', () => {
    const sps = parseSps(
      makeSps({ profileIdc: 100, levelIdc: 40, widthMbs: 120, heightMbs: 68, cropBottom: 4 }),
    );
    expect([sps.width, sps.height, sps.codec]).toEqual([1920, 1080, 'avc1.640028']);
  });

  it('builds an avcC record', () => {
    const sps = makeSps({ profileIdc: 100, levelIdc: 40, widthMbs: 120, heightMbs: 68 });
    const avcC = avcDecoderConfig(sps, PPS);
    expect(Array.from(avcC.subarray(0, 8))).toEqual([1, 100, 0, 40, 0xff, 0xe1, 0, sps.length]);
    expect(avcC.subarray(8, 8 + sps.length)).toEqual(sps);
    expect(Array.from(avcC.subarray(8 + sps.length, 11 + sps.length))).toEqual([1, 0, PPS.length]);
    expect(avcC.length).toBe(11 + sps.length + PPS.length);
  });

  it('length-prefixes NAL units', () => {
    expect(Array.from(toLengthPrefixed([new Uint8Array([7, 8]), new Uint8Array([9])]))).toEqual([
      0, 0, 0, 2, 7, 8, 0, 0, 0, 1, 9,
    ]);
  });
});

describe('AAC', () => {
  it('splits ADTS frames and reads the configuration', () => {
    const data = concat([adtsFrame([1, 2, 3]), new Uint8Array([0x00]), adtsFrame([4, 5])]);
    const parsed = parseAdts(data);
    expect(parsed?.config).toEqual({
      objectType: 2,
      samplingIndex: 4,
      sampleRate: 44100,
      channels: 2,
    });
    expect(parsed?.frames).toEqual([new Uint8Array([1, 2, 3]), new Uint8Array([4, 5])]);
  });

  it('ignores a truncated final frame', () => {
    const frame = adtsFrame([1, 2, 3]);
    expect(parseAdts(concat([frame, frame.subarray(0, 8)]))?.frames).toHaveLength(1);
  });

  it('returns null without ADTS frames', () => {
    expect(parseAdts(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))).toBeNull();
  });

  it('builds the AudioSpecificConfig (AAC-LC, 44.1 kHz, stereo is 12 10)', () => {
    expect(
      Array.from(
        audioSpecificConfig({ objectType: 2, samplingIndex: 4, sampleRate: 44100, channels: 2 }),
      ),
    ).toEqual([0x12, 0x10]);
    expect(
      Array.from(
        audioSpecificConfig({ objectType: 2, samplingIndex: 3, sampleRate: 48000, channels: 1 }),
      ),
    ).toEqual([0x11, 0x88]);
  });

  it('reads the packed-audio timestamp from the ID3 PRIV frame, including bit 33', () => {
    const pts = 2 ** 32 + 900_000;
    const tag = id3Timestamp(pts);
    const data = concat([tag, adtsFrame([1])]);
    expect(readPackedAudioHeader(data)).toEqual({ pts, payloadOffset: tag.length });
  });

  it('reports no timestamp when there is no ID3 tag', () => {
    expect(readPackedAudioHeader(adtsFrame([1]))).toEqual({ pts: null, payloadOffset: 0 });
  });
});
