/**
 * MPEG-2 transport stream demuxer (ISO/IEC 13818-1): 188-byte packets carrying
 * a PAT, which points at a PMT, which lists the elementary streams by PID.
 * Each stream's packets are reassembled into PES packets with their timestamps.
 */

export const PACKET_SIZE = 188;
const SYNC_BYTE = 0x47;

export const STREAM_TYPE_H264 = 0x1b;
export const STREAM_TYPE_AAC = 0x0f;

const UNSUPPORTED_STREAM_TYPES: Record<number, string> = {
  0x03: 'MPEG-1 audio',
  0x04: 'MPEG-2 audio',
  0x24: 'HEVC video',
  0x81: 'AC-3 audio',
  0x87: 'E-AC-3 audio',
};

export interface Pes {
  /** 90 kHz ticks, 33 bits. */
  pts?: number;
  dts?: number;
  data: Uint8Array;
  /**
   * False when the PES declared a length and the segment ended before all of
   * it arrived: the rest is at the start of the next segment.
   */
  complete: boolean;
}

export interface DemuxedTs {
  video: Pes[];
  audio: Pes[];
  /** Audio payload before the segment's first audio PES: the end of one from the previous segment. */
  audioContinuation: Uint8Array;
  /** Codecs present that we cannot play, for the debug overlay. */
  unsupported: string[];
}

export class DemuxError extends Error {
  override name = 'DemuxError';
}

/** 33-bit timestamp packed into 5 bytes with marker bits. */
function readTimestamp(b: Uint8Array, at: number): number {
  return (
    ((b[at]! >> 1) & 0x07) * 2 ** 30 +
    ((b[at + 1]! << 22) | ((b[at + 2]! >> 1) << 15) | (b[at + 3]! << 7) | (b[at + 4]! >> 1))
  );
}

function parsePes(data: Uint8Array): Pes | null {
  // packet_start_code_prefix 0x000001
  if (data.length < 9 || data[0] !== 0 || data[1] !== 0 || data[2] !== 1) return null;
  const flags = data[7]!;
  const headerLength = data[8]!;
  const declared = (data[4]! << 8) | data[5]!; // PES_packet_length; 0 = unbounded (video)
  const pes: Pes = {
    data: data.subarray(9 + headerLength),
    complete: declared === 0 || data.length >= 6 + declared,
  };
  if (flags & 0x80) pes.pts = readTimestamp(data, 9);
  if ((flags & 0xc0) === 0xc0) pes.dts = readTimestamp(data, 14);
  return pes;
}

/** Finds the first offset at which packets line up on sync bytes. */
function findSync(data: Uint8Array): number {
  for (let i = 0; i < Math.min(PACKET_SIZE, data.length); i++) {
    if (
      data[i] === SYNC_BYTE &&
      (i + PACKET_SIZE >= data.length || data[i + PACKET_SIZE] === SYNC_BYTE)
    ) {
      return i;
    }
  }
  return -1;
}

export function demuxTs(data: Uint8Array): DemuxedTs {
  const start = findSync(data);
  if (start === -1) throw new DemuxError('No MPEG-TS sync byte found.');

  let pmtPid = -1;
  let videoPid = -1;
  let audioPid = -1;
  const unsupported = new Set<string>();
  const chunks = new Map<number, Uint8Array[]>();
  const result: DemuxedTs = {
    video: [],
    audio: [],
    audioContinuation: new Uint8Array(0),
    unsupported: [],
  };
  const audioHead: Uint8Array[] = [];

  const flush = (pid: number) => {
    const parts = chunks.get(pid);
    if (!parts?.length) return;
    chunks.set(pid, []);
    let length = 0;
    for (const p of parts) length += p.length;
    const joined = new Uint8Array(length);
    let offset = 0;
    for (const p of parts) {
      joined.set(p, offset);
      offset += p.length;
    }
    const pes = parsePes(joined);
    if (!pes) return;
    if (pid === videoPid) result.video.push(pes);
    else if (pid === audioPid) result.audio.push(pes);
  };

  for (let at = start; at + PACKET_SIZE <= data.length; at += PACKET_SIZE) {
    if (data[at] !== SYNC_BYTE) throw new DemuxError(`Lost sync at byte ${at}.`);
    const unitStart = (data[at + 1]! & 0x40) !== 0;
    const pid = ((data[at + 1]! & 0x1f) << 8) | data[at + 2]!;
    const adaptation = (data[at + 3]! >> 4) & 0x03;

    let offset = at + 4;
    if (adaptation & 0x02) offset += 1 + data[at + 4]!;
    if (!(adaptation & 0x01) || offset >= at + PACKET_SIZE) continue; // no payload
    const payload = data.subarray(offset, at + PACKET_SIZE);

    if (pid === 0 && unitStart) {
      // PAT: skip pointer field, then the 8-byte section header; first program's PMT PID.
      const section = payload.subarray(1 + payload[0]!);
      pmtPid = ((section[10]! & 0x1f) << 8) | section[11]!;
    } else if (pid === pmtPid && unitStart) {
      const section = payload.subarray(1 + payload[0]!);
      const sectionLength = ((section[1]! & 0x0f) << 8) | section[2]!;
      const programInfoLength = ((section[10]! & 0x0f) << 8) | section[11]!;
      const end = Math.min(3 + sectionLength - 4, section.length); // minus CRC
      for (let i = 12 + programInfoLength; i + 5 <= end;) {
        const streamType = section[i]!;
        const esPid = ((section[i + 1]! & 0x1f) << 8) | section[i + 2]!;
        const infoLength = ((section[i + 3]! & 0x0f) << 8) | section[i + 4]!;
        if (streamType === STREAM_TYPE_H264 && videoPid === -1) videoPid = esPid;
        else if (streamType === STREAM_TYPE_AAC && audioPid === -1) audioPid = esPid;
        else if (UNSUPPORTED_STREAM_TYPES[streamType]) {
          unsupported.add(UNSUPPORTED_STREAM_TYPES[streamType]);
        }
        i += 5 + infoLength;
      }
    } else if (pid === videoPid || pid === audioPid) {
      if (unitStart) flush(pid);
      let parts = chunks.get(pid);
      if (!parts) chunks.set(pid, (parts = []));
      if (unitStart || parts.length > 0) parts.push(payload);
      // Before the first PES starts: the tail of one from the previous segment.
      else if (pid === audioPid) audioHead.push(payload);
    }
  }
  if (videoPid !== -1) flush(videoPid);
  if (audioPid !== -1) flush(audioPid);

  result.unsupported = [...unsupported];
  if (audioHead.length) {
    const length = audioHead.reduce((n, p) => n + p.length, 0);
    const joined = new Uint8Array(length);
    let offset = 0;
    for (const p of audioHead) {
      joined.set(p, offset);
      offset += p.length;
    }
    result.audioContinuation = joined;
  }
  return result;
}
