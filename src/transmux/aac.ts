/** ADTS-framed AAC (ISO/IEC 13818-7 / 14496-3) and Apple's packed-audio ID3 timestamp. */

export const SAMPLE_RATES = [
  96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350,
];

export const SAMPLES_PER_AAC_FRAME = 1024;

export interface AacConfig {
  /** MPEG-4 audio object type: 2 is AAC-LC. */
  objectType: number;
  samplingIndex: number;
  sampleRate: number;
  channels: number;
}

export interface AacFrames {
  config: AacConfig;
  /** Raw AAC frames, without ADTS headers. */
  frames: Uint8Array[];
  /** Offset of each frame's ADTS header in the input. */
  offsets: number[];
}

/** Splits ADTS data into raw AAC frames, skipping junk between frames. */
export function parseAdts(data: Uint8Array): AacFrames | null {
  let config: AacConfig | null = null;
  const frames: Uint8Array[] = [];
  const offsets: number[] = [];
  let i = 0;
  while (i + 7 <= data.length) {
    if (data[i] !== 0xff || (data[i + 1]! & 0xf6) !== 0xf0) {
      i++;
      continue;
    }
    const protectionAbsent = data[i + 1]! & 0x01;
    const headerLength = protectionAbsent ? 7 : 9;
    const frameLength =
      ((data[i + 3]! & 0x03) << 11) | (data[i + 4]! << 3) | ((data[i + 5]! & 0xe0) >> 5);
    if (frameLength < headerLength || i + frameLength > data.length) break;

    if (!config) {
      const samplingIndex = (data[i + 2]! >> 2) & 0x0f;
      config = {
        objectType: ((data[i + 2]! >> 6) & 0x03) + 1,
        samplingIndex,
        sampleRate: SAMPLE_RATES[samplingIndex] ?? 44100,
        channels: ((data[i + 2]! & 0x01) << 2) | ((data[i + 3]! >> 6) & 0x03),
      };
    }
    frames.push(data.subarray(i + headerLength, i + frameLength));
    offsets.push(i);
    i += frameLength;
  }
  return config ? { config, frames, offsets } : null;
}

/** AudioSpecificConfig (ISO/IEC 14496-3 §1.6.2.1), two bytes for these streams. */
export function audioSpecificConfig(config: AacConfig): Uint8Array {
  return new Uint8Array([
    (config.objectType << 3) | (config.samplingIndex >> 1),
    ((config.samplingIndex & 1) << 7) | (config.channels << 3),
  ]);
}

const TIMESTAMP_OWNER = 'com.apple.streaming.transportStreamTimestamp';

function syncsafe(b: Uint8Array, at: number): number {
  return (
    ((b[at]! & 0x7f) << 21) |
    ((b[at + 1]! & 0x7f) << 14) |
    ((b[at + 2]! & 0x7f) << 7) |
    (b[at + 3]! & 0x7f)
  );
}

/**
 * HLS packed audio (`.aac` segments) starts with an ID3 tag whose PRIV frame
 * carries the segment's 33-bit, 90 kHz timestamp (RFC 8216 §3.4).
 */
export function readPackedAudioHeader(data: Uint8Array): {
  pts: number | null;
  payloadOffset: number;
} {
  let offset = 0;
  let pts: number | null = null;
  // There may be several ID3 tags in a row.
  while (data[offset] === 0x49 && data[offset + 1] === 0x44 && data[offset + 2] === 0x33) {
    const version = data[offset + 3]!;
    const hasFooter = (data[offset + 5]! & 0x10) !== 0;
    const size = syncsafe(data, offset + 6);
    const end = offset + 10 + size;

    for (let at = offset + 10; at + 10 <= end;) {
      const id = String.fromCharCode(data[at]!, data[at + 1]!, data[at + 2]!, data[at + 3]!);
      const frameSize =
        version >= 4
          ? syncsafe(data, at + 4)
          : ((data[at + 4]! << 24) |
              (data[at + 5]! << 16) |
              (data[at + 6]! << 8) |
              data[at + 7]!) >>>
            0;
      if (!/^[A-Z0-9]{4}$/.test(id) || frameSize === 0) break;
      const body = data.subarray(at + 10, at + 10 + frameSize);
      if (id === 'PRIV') {
        const nul = body.indexOf(0);
        const owner = String.fromCharCode(...body.subarray(0, nul));
        if (owner === TIMESTAMP_OWNER && body.length >= nul + 9) {
          const t = body.subarray(nul + 1, nul + 9);
          pts =
            (t[3]! & 0x01) * 2 ** 32 +
            (((t[4]! << 24) | (t[5]! << 16) | (t[6]! << 8) | t[7]!) >>> 0);
        }
      }
      at += 10 + frameSize;
    }
    offset = end + (hasFooter ? 10 : 0);
  }
  return { pts, payloadOffset: offset };
}
