import { describe, expect, it } from 'vitest';
import { box, initSegment, mediaSegment, type TrackInfo } from '../../src/transmux/mp4.ts';
import { readStartTime, readTimescales } from '../../src/transmux/mp4-read.ts';

const video: TrackInfo = {
  type: 'video',
  id: 1,
  timescale: 90000,
  width: 1280,
  height: 720,
  avcC: new Uint8Array([1, 0x64, 0, 0x1f, 0xff, 0xe1, 0, 1, 0x67, 1, 0, 1, 0x68]),
};

const audio: TrackInfo = {
  type: 'audio',
  id: 2,
  timescale: 48000,
  sampleRate: 48000,
  channels: 2,
  config: new Uint8Array([0x11, 0x90]),
};

/** Top-level box types and sizes, checking they tile the buffer exactly. */
function topLevel(data: Uint8Array): Array<[string, number]> {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const out: Array<[string, number]> = [];
  for (let at = 0; at < data.length;) {
    const size = view.getUint32(at);
    out.push([String.fromCharCode(...data.subarray(at + 4, at + 8)), size]);
    at += size;
    if (at > data.length) throw new Error('box overruns buffer');
  }
  return out;
}

function indexOf(data: Uint8Array, type: string): number {
  const needle = [...type].map((c) => c.charCodeAt(0));
  for (let i = 0; i + 4 <= data.length; i++) {
    if (needle.every((b, j) => data[i + j] === b)) return i - 4; // start of box
  }
  return -1;
}

describe('box', () => {
  it('writes size and type before the payload', () => {
    expect(Array.from(box('free', [1, 2], new Uint8Array([3])))).toEqual([
      0, 0, 0, 11, 0x66, 0x72, 0x65, 0x65, 1, 2, 3,
    ]);
  });
});

describe('initSegment', () => {
  it('is ftyp + moov, and its timescale can be read back', () => {
    const init = initSegment(video);
    expect(topLevel(init).map(([type]) => type)).toEqual(['ftyp', 'moov']);
    expect(readTimescales(init)).toEqual(new Map([[1, 90000]]));
    expect(indexOf(init, 'avcC')).toBeGreaterThan(0);
    expect(indexOf(init, 'vmhd')).toBeGreaterThan(0);
  });

  it('describes AAC audio with an esds carrying the AudioSpecificConfig', () => {
    const init = initSegment(audio);
    expect(readTimescales(init)).toEqual(new Map([[2, 48000]]));
    const esds = indexOf(init, 'esds');
    expect(esds).toBeGreaterThan(0);
    const body = Array.from(init.subarray(esds, esds + 60));
    const dsi = body.findIndex((b, i) => b === 0x05 && body[i + 1] === 2);
    expect(body.slice(dsi + 2, dsi + 4)).toEqual([0x11, 0x90]);
  });
});

describe('mediaSegment', () => {
  const samples = [
    { data: new Uint8Array([1, 1, 1]), duration: 3000, compositionOffset: 3000, keyframe: true },
    { data: new Uint8Array([2, 2]), duration: 3000, compositionOffset: 0, keyframe: false },
  ];

  it('is moof + mdat, with trun pointing at the first sample byte', () => {
    const fragment = mediaSegment(7, video, 900_000, samples);
    const boxes = topLevel(fragment);
    expect(boxes.map(([type]) => type)).toEqual(['moof', 'mdat']);

    const view = new DataView(fragment.buffer);
    const trun = indexOf(fragment, 'trun');
    expect(view.getUint32(trun + 12)).toBe(2); // sample_count
    const dataOffset = view.getUint32(trun + 16);
    expect(Array.from(fragment.subarray(dataOffset, dataOffset + 5))).toEqual([1, 1, 1, 2, 2]);

    const mfhd = indexOf(fragment, 'mfhd');
    expect(view.getUint32(mfhd + 12)).toBe(7);
  });

  it('records the decode time in tfdt (64-bit)', () => {
    const big = 2 ** 33 + 90_000;
    const fragment = mediaSegment(1, video, big, samples);
    expect(readStartTime(fragment, new Map([[1, 90000]]))).toBe(big / 90000);
  });

  it('writes smaller trun entries for audio', () => {
    const audioSamples = samples.map((s) => ({
      ...s,
      duration: 1024,
      compositionOffset: 0,
      keyframe: true,
    }));
    const fragment = mediaSegment(1, audio, 48_000, audioSamples);
    const view = new DataView(fragment.buffer);
    const trun = indexOf(fragment, 'trun');
    expect(view.getUint32(trun) /* size */).toBe(20 + 2 * 8);
    const dataOffset = view.getUint32(trun + 16);
    expect(fragment[dataOffset]).toBe(1);
    expect(readStartTime(fragment, new Map([[2, 48000]]))).toBe(1);
  });
});
