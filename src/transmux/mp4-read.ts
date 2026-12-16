/**
 * Just enough MP4 reading for passthrough fMP4 segments: track timescales from
 * the init segment and the first fragment's decode time, so the player can line
 * media time up with playlist time.
 */

interface BoxRef {
  type: string;
  start: number;
  /** Offset of the box's payload. */
  body: number;
  end: number;
}

// Not getBigUint64: old engines have no BigInt.
function getUint64(view: DataView, at: number): number {
  return view.getUint32(at) * 2 ** 32 + view.getUint32(at + 4);
}

function readBoxes(data: Uint8Array, from: number, to: number): BoxRef[] {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const boxes: BoxRef[] = [];
  let at = from;
  while (at + 8 <= to) {
    let size = view.getUint32(at);
    const type = String.fromCharCode(data[at + 4]!, data[at + 5]!, data[at + 6]!, data[at + 7]!);
    let body = at + 8;
    if (size === 1) {
      size = getUint64(view, at + 8);
      body += 8;
    } else if (size === 0) {
      size = to - at;
    }
    if (size < 8 || at + size > to) break;
    boxes.push({ type, start: at, body, end: at + size });
    at += size;
  }
  return boxes;
}

function find(data: Uint8Array, path: string[], from = 0, to = data.length): BoxRef[] {
  const [head, ...rest] = path;
  const matches = readBoxes(data, from, to).filter((b) => b.type === head);
  if (rest.length === 0) return matches;
  return matches.flatMap((b) => find(data, rest, b.body, b.end));
}

/** track_ID → timescale, from `moov/trak/(tkhd, mdia/mdhd)`. */
export function readTimescales(init: Uint8Array): Map<number, number> {
  const view = new DataView(init.buffer, init.byteOffset, init.byteLength);
  const result = new Map<number, number>();
  for (const trak of find(init, ['moov', 'trak'])) {
    const tkhd = find(init, ['tkhd'], trak.body, trak.end)[0];
    const mdhd = find(init, ['mdia', 'mdhd'], trak.body, trak.end)[0];
    if (!tkhd || !mdhd) continue;
    const tkhdV1 = init[tkhd.body] === 1;
    const trackId = view.getUint32(tkhd.body + (tkhdV1 ? 20 : 12));
    const mdhdV1 = init[mdhd.body] === 1;
    const timescale = view.getUint32(mdhd.body + (mdhdV1 ? 20 : 12));
    result.set(trackId, timescale);
  }
  return result;
}

/** Earliest `tfdt` base media decode time in a fragment, in seconds. */
export function readStartTime(
  fragment: Uint8Array,
  timescales: Map<number, number>,
): number | null {
  const view = new DataView(fragment.buffer, fragment.byteOffset, fragment.byteLength);
  let earliest: number | null = null;
  for (const traf of find(fragment, ['moof', 'traf'])) {
    const tfhd = find(fragment, ['tfhd'], traf.body, traf.end)[0];
    const tfdt = find(fragment, ['tfdt'], traf.body, traf.end)[0];
    if (!tfhd || !tfdt) continue;
    const timescale = timescales.get(view.getUint32(tfhd.body + 4));
    if (!timescale) continue;
    const decodeTime =
      fragment[tfdt.body] === 1 ? getUint64(view, tfdt.body + 4) : view.getUint32(tfdt.body + 4);
    const seconds = decodeTime / timescale;
    if (earliest === null || seconds < earliest) earliest = seconds;
  }
  return earliest;
}
