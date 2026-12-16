/** Buffer arithmetic, kept free of MSE objects so it can be tested directly. */

export type Range = readonly [start: number, end: number];

/** Converts a TimeRanges object into plain pairs. */
export function toRanges(ranges: TimeRanges): Range[] {
  const out: Range[] = [];
  for (let i = 0; i < ranges.length; i++) out.push([ranges.start(i), ranges.end(i)]);
  return out;
}

/**
 * Seconds of media buffered contiguously from `time`. Gaps up to `tolerance`
 * are bridged: the decoder plays across them (for example between segments
 * whose timestamps do not quite meet).
 */
export function bufferedAhead(ranges: readonly Range[], time: number, tolerance = 0.3): number {
  let end: number | null = null;
  for (const [start, rangeEnd] of ranges) {
    if (end === null) {
      if (start - tolerance <= time && time < rangeEnd) end = rangeEnd;
    } else if (start - tolerance <= end) {
      end = Math.max(end, rangeEnd);
    } else {
      break;
    }
  }
  return end === null ? 0 : end - time;
}

/** The smallest buffer-ahead over several tracks: playback stalls on the shortest. */
export function minBufferedAhead(tracks: readonly (readonly Range[])[], time: number): number {
  if (tracks.length === 0) return 0;
  return Math.min(...tracks.map((ranges) => bufferedAhead(ranges, time)));
}

export interface TimedSegment {
  start: number;
  duration: number;
}

/** Index of the segment containing `time` (binary search); clamps to the ends. */
export function segmentIndexAt(segments: readonly TimedSegment[], time: number): number {
  if (segments.length === 0) return -1;
  let low = 0;
  let high = segments.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if ((segments[mid]?.start ?? Infinity) <= time) low = mid;
    else high = mid - 1;
  }
  return low;
}

/**
 * What to evict behind the playhead, keeping `backBuffer` seconds for short
 * seeks back. Returns null when there is less than `minimum` to remove, so
 * we do not churn the SourceBuffer with tiny removals.
 */
export function evictionRange(
  ranges: readonly Range[],
  time: number,
  backBuffer: number,
  minimum = 5,
): Range | null {
  const first = ranges[0];
  if (!first) return null;
  const end = time - backBuffer;
  return end - first[0] >= minimum ? [first[0], end] : null;
}

/** Whether `time` is inside a buffered range (with a little tolerance). */
export function isBuffered(ranges: readonly Range[], time: number, tolerance = 0.1): boolean {
  return ranges.some(([start, end]) => start - tolerance <= time && time < end);
}
