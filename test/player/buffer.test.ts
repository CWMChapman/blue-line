import { describe, expect, it } from 'vitest';
import {
  bufferedAhead,
  evictionRange,
  isBuffered,
  minBufferedAhead,
  segmentIndexAt,
} from '../../src/player/buffer.ts';

describe('bufferedAhead', () => {
  it('measures from the playhead to the end of its range', () => {
    expect(bufferedAhead([[0, 30]], 10)).toBe(20);
  });

  it('is zero when the playhead is outside every range', () => {
    expect(bufferedAhead([[20, 30]], 10)).toBe(0);
    expect(bufferedAhead([], 10)).toBe(0);
  });

  it('bridges small gaps between ranges but not large ones', () => {
    expect(
      bufferedAhead(
        [
          [0, 10],
          [10.1, 20],
          [30, 40],
        ],
        5,
      ),
    ).toBeCloseTo(15);
  });

  it('accepts a playhead just before a range start', () => {
    expect(bufferedAhead([[10.05, 20]], 10)).toBeCloseTo(10);
  });

  it('takes the shortest track when there are several', () => {
    expect(minBufferedAhead([[[0, 30]], [[0, 12]]], 10)).toBe(2);
    expect(minBufferedAhead([], 10)).toBe(0);
  });
});

describe('segmentIndexAt', () => {
  const segments = [0, 6, 12, 18].map((start) => ({ start, duration: 6 }));

  it.each([
    [0, 0],
    [5.9, 0],
    [6, 1],
    [13, 2],
    [23, 3],
    [100, 3],
    [-1, 0],
  ])('time %d is in segment %d', (time, index) => {
    expect(segmentIndexAt(segments, time)).toBe(index);
  });

  it('is -1 without segments', () => {
    expect(segmentIndexAt([], 3)).toBe(-1);
  });
});

describe('evictionRange', () => {
  it('removes what is more than the back buffer behind the playhead', () => {
    expect(evictionRange([[0, 100]], 60, 20)).toEqual([0, 40]);
  });

  it('does nothing for small amounts', () => {
    expect(evictionRange([[30, 100]], 52, 20)).toBeNull();
    expect(evictionRange([], 60, 20)).toBeNull();
  });
});

describe('isBuffered', () => {
  it('checks whether a time is inside a range', () => {
    expect(isBuffered([[10, 20]], 15)).toBe(true);
    expect(isBuffered([[10, 20]], 9.95)).toBe(true);
    expect(isBuffered([[10, 20]], 20)).toBe(false);
    expect(isBuffered([[10, 20]], 25)).toBe(false);
  });
});
