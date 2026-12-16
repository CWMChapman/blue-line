/**
 * Builders for synthetic media test data: H.264 parameter sets, ADTS frames,
 * ID3 tags and MPEG-TS packets. No real media is committed to the repo.
 */

export class BitWriter {
  private bits: number[] = [];

  u(count: number, value: number): this {
    for (let i = count - 1; i >= 0; i--) this.bits.push(Math.floor(value / 2 ** i) % 2);
    return this;
  }

  ue(value: number): this {
    const v = value + 1;
    const length = Math.floor(Math.log2(v));
    this.u(length, 0);
    return this.u(length + 1, v);
  }

  se(value: number): this {
    return this.ue(value > 0 ? 2 * value - 1 : -2 * value);
  }

  bytes(): Uint8Array {
    const bits = [...this.bits, 1]; // rbsp_stop_one_bit
    while (bits.length % 8) bits.push(0);
    const out = new Uint8Array(bits.length / 8);
    bits.forEach((bit, i) => {
      out[i >> 3]! |= bit << (7 - (i & 7));
    });
    return out;
  }
}

export interface SpsOptions {
  profileIdc: number;
  levelIdc: number;
  widthMbs: number;
  heightMbs: number;
  cropBottom?: number;
  cropRight?: number;
}

/** A sequence parameter set NAL (type 7) for the given frame size. */
export function makeSps(o: SpsOptions): Uint8Array {
  const w = new BitWriter().u(8, o.profileIdc).u(8, 0).u(8, o.levelIdc).ue(0);
  if (o.profileIdc === 100) {
    w.ue(1).ue(0).ue(0).u(1, 0).u(1, 0); // 4:2:0, 8-bit, no scaling matrix
  }
  w.ue(0) // log2_max_frame_num_minus4
    .ue(0) // pic_order_cnt_type
    .ue(0) // log2_max_pic_order_cnt_lsb_minus4
    .ue(1) // max_num_ref_frames
    .u(1, 0)
    .ue(o.widthMbs - 1)
    .ue(o.heightMbs - 1)
    .u(1, 1) // frame_mbs_only
    .u(1, 1); // direct_8x8_inference
  const crop = (o.cropBottom ?? 0) > 0 || (o.cropRight ?? 0) > 0;
  w.u(1, crop ? 1 : 0);
  if (crop)
    w.ue(0)
      .ue(o.cropRight ?? 0)
      .ue(0)
      .ue(o.cropBottom ?? 0);
  w.u(1, 0); // vui_parameters_present_flag
  return new Uint8Array([0x67, ...w.bytes()]);
}

export const PPS = new Uint8Array([0x68, 0xce, 0x3c, 0x80]);
export const AUD = new Uint8Array([0x09, 0xf0]);
export const idrSlice = (tag: number) => new Uint8Array([0x65, 0x88, 0x84, tag]);
export const pSlice = (tag: number) => new Uint8Array([0x41, 0x9a, 0x02, tag]);

export function annexB(nals: Uint8Array[], fourByte = true): Uint8Array {
  const parts: number[] = [];
  for (const nal of nals) parts.push(...(fourByte ? [0, 0, 0, 1] : [0, 0, 1]), ...nal);
  return new Uint8Array(parts);
}

/** One ADTS frame: AAC-LC by default. */
export function adtsFrame(
  payload: number[],
  samplingIndex = 4,
  channels = 2,
  profile = 1,
): Uint8Array {
  const length = 7 + payload.length;
  return new Uint8Array([
    0xff,
    0xf1, // MPEG-4, no CRC
    (profile << 6) | (samplingIndex << 2) | (channels >> 2),
    ((channels & 3) << 6) | (length >> 11),
    (length >> 3) & 0xff,
    ((length & 7) << 5) | 0x1f,
    0xfc,
    ...payload,
  ]);
}

function syncsafe(n: number): number[] {
  return [(n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f];
}

/** An ID3v2.4 tag with Apple's transport stream timestamp PRIV frame. */
export function id3Timestamp(pts: number): Uint8Array {
  const owner = [...'com.apple.streaming.transportStreamTimestamp'].map((c) => c.charCodeAt(0));
  const high = Math.floor(pts / 2 ** 32);
  const low = pts % 2 ** 32;
  const body = [
    ...owner,
    0,
    0,
    0,
    0,
    high,
    (low >>> 24) & 0xff,
    (low >>> 16) & 0xff,
    (low >>> 8) & 0xff,
    low & 0xff,
  ];
  const frame = [...'PRIV'].map((c) => c.charCodeAt(0)).concat(syncsafe(body.length), [0, 0], body);
  return new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0, ...syncsafe(frame.length), ...frame]);
}

function timestamp(prefix: number, ts: number): number[] {
  const high = Math.floor(ts / 2 ** 30);
  const low = ts % 2 ** 30;
  return [
    (prefix << 4) | (high << 1) | 1,
    (low >> 22) & 0xff,
    (((low >> 15) & 0x7f) << 1) | 1,
    (low >> 7) & 0xff,
    ((low & 0x7f) << 1) | 1,
  ];
}

export function pes(
  streamId: number,
  data: Uint8Array,
  pts?: number,
  dts?: number,
  bounded = false,
): Uint8Array {
  const header: number[] = [];
  let flags = 0;
  if (pts !== undefined && dts !== undefined) {
    flags = 0xc0;
    header.push(...timestamp(3, pts), ...timestamp(1, dts));
  } else if (pts !== undefined) {
    flags = 0x80;
    header.push(...timestamp(2, pts));
  }
  // PES_packet_length counts the bytes after itself; 0 means unbounded.
  const length = bounded ? 3 + header.length + data.length : 0;
  return new Uint8Array([
    0,
    0,
    1,
    streamId,
    length >> 8,
    length & 0xff,
    0x80,
    flags,
    header.length,
    ...header,
    ...data,
  ]);
}

/** Splits a payload into 188-byte TS packets, padding the last with adaptation stuffing. */
export function tsPackets(pid: number, payload: Uint8Array, pointerField = false): Uint8Array[] {
  const data = pointerField ? new Uint8Array([0, ...payload]) : payload;
  const packets: Uint8Array[] = [];
  let offset = 0;
  let counter = 0;
  while (offset < data.length) {
    const packet = new Uint8Array(188).fill(0xff);
    packet[0] = 0x47;
    packet[1] = (offset === 0 ? 0x40 : 0) | ((pid >> 8) & 0x1f);
    packet[2] = pid & 0xff;
    const room = 184;
    const remaining = data.length - offset;
    if (remaining >= room) {
      packet[3] = 0x10 | (counter & 0x0f);
      packet.set(data.subarray(offset, offset + room), 4);
      offset += room;
    } else {
      const stuffing = room - remaining; // includes the adaptation_field_length byte
      packet[3] = 0x30 | (counter & 0x0f);
      packet[4] = stuffing - 1;
      if (stuffing > 1) packet[5] = 0x00; // adaptation flags
      packet.set(data.subarray(offset), 4 + stuffing);
      offset = data.length;
    }
    counter++;
    packets.push(packet);
  }
  return packets;
}

export const PMT_PID = 0x1000;
export const VIDEO_PID = 0x100;
export const AUDIO_PID = 0x101;

export function patPacket(): Uint8Array {
  const section = [
    0x00,
    0xb0,
    13,
    0,
    1,
    0xc1,
    0,
    0,
    0,
    1,
    0xe0 | (PMT_PID >> 8),
    PMT_PID & 0xff,
    0,
    0,
    0,
    0,
  ];
  return tsPackets(0, new Uint8Array(section), true)[0]!;
}

export function pmtPacket(streams: Array<{ type: number; pid: number }>): Uint8Array {
  const entries = streams.flatMap((s) => [s.type, 0xe0 | (s.pid >> 8), s.pid & 0xff, 0xf0, 0]);
  const sectionLength = 9 + entries.length + 4;
  const section = [
    0x02,
    0xb0 | (sectionLength >> 8),
    sectionLength & 0xff,
    0,
    1,
    0xc1,
    0,
    0,
    0xe0 | (VIDEO_PID >> 8),
    VIDEO_PID & 0xff, // PCR PID
    0xf0,
    0, // program_info_length
    ...entries,
    0,
    0,
    0,
    0, // CRC (not checked)
  ];
  return tsPackets(PMT_PID, new Uint8Array(section), true)[0]!;
}

export function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}
