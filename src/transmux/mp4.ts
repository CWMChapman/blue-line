/**
 * Writes fragmented MP4 (ISO/IEC 14496-12): an init segment (`ftyp` + `moov`)
 * describing one track, then `moof` + `mdat` fragments carrying its samples.
 * This is the format Media Source Extensions accepts for H.264 and AAC.
 */
import { concatBytes } from './bits.ts';

export interface VideoTrackInfo {
  type: 'video';
  id: number;
  timescale: number;
  width: number;
  height: number;
  /** AVCDecoderConfigurationRecord. */
  avcC: Uint8Array;
}

export interface AudioTrackInfo {
  type: 'audio';
  id: number;
  timescale: number;
  sampleRate: number;
  channels: number;
  /** AudioSpecificConfig. */
  config: Uint8Array;
}

export type TrackInfo = VideoTrackInfo | AudioTrackInfo;

export interface Sample {
  data: Uint8Array;
  /** In track timescale units. */
  duration: number;
  /** Presentation minus decode time, in track timescale units. */
  compositionOffset: number;
  keyframe: boolean;
}

function fourcc(type: string): number[] {
  return [type.charCodeAt(0), type.charCodeAt(1), type.charCodeAt(2), type.charCodeAt(3)];
}

function u16(n: number): number[] {
  return [(n >> 8) & 0xff, n & 0xff];
}

function u32(n: number): number[] {
  return [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
}

function u64(n: number): number[] {
  const high = Math.floor(n / 2 ** 32);
  return [...u32(high), ...u32(n - high * 2 ** 32)];
}

type Part = Uint8Array | number[];

export function box(type: string, ...parts: Part[]): Uint8Array {
  const body = concatBytes(parts.map((p) => (p instanceof Uint8Array ? p : new Uint8Array(p))));
  const out = new Uint8Array(8 + body.length);
  out.set(u32(out.length), 0);
  out.set(fourcc(type), 4);
  out.set(body, 8);
  return out;
}

function fullBox(type: string, version: number, flags: number, ...parts: Part[]): Uint8Array {
  return box(type, [version, (flags >> 16) & 0xff, (flags >> 8) & 0xff, flags & 0xff], ...parts);
}

const MATRIX = [
  ...u32(0x00010000),
  ...u32(0),
  ...u32(0),
  ...u32(0),
  ...u32(0x00010000),
  ...u32(0),
  ...u32(0),
  ...u32(0),
  ...u32(0x40000000),
];

function zeros(n: number): number[] {
  return new Array<number>(n).fill(0);
}

function sampleEntry(track: TrackInfo): Uint8Array {
  if (track.type === 'video') {
    return box(
      'avc1',
      zeros(6),
      u16(1), // reserved, data_reference_index
      zeros(16), // pre_defined, reserved
      u16(track.width),
      u16(track.height),
      u32(0x00480000),
      u32(0x00480000), // 72 dpi
      u32(0),
      u16(1), // reserved, frame_count
      zeros(32), // compressorname
      u16(0x0018),
      u16(0xffff), // depth, pre_defined
      box('avcC', track.avcC),
    );
  }

  // ES_Descriptor wrapping the AudioSpecificConfig (ISO/IEC 14496-1 §7.2.6.5).
  const decoderSpecific = [0x05, track.config.length, ...track.config];
  const decoderConfig = [
    0x04,
    13 + decoderSpecific.length,
    0x40, // objectTypeIndication: MPEG-4 audio
    0x15, // streamType audio, upStream 0, reserved 1
    0,
    0,
    0, // bufferSizeDB
    ...u32(0),
    ...u32(0), // max and average bitrate
    ...decoderSpecific,
  ];
  const esDescriptor = [
    0x03,
    3 + decoderConfig.length + 3,
    ...u16(0),
    0,
    ...decoderConfig,
    0x06,
    1,
    0x02,
  ];
  return box(
    'mp4a',
    zeros(6),
    u16(1),
    zeros(8), // reserved
    u16(track.channels),
    u16(16), // channelcount, samplesize
    zeros(4), // pre_defined, reserved
    u32(track.sampleRate * 65536), // samplerate as 16.16
    fullBox('esds', 0, 0, esDescriptor),
  );
}

export function initSegment(track: TrackInfo): Uint8Array {
  const video = track.type === 'video';
  const ftyp = box(
    'ftyp',
    fourcc('isom'),
    u32(1),
    fourcc('isom'),
    fourcc('iso6'),
    fourcc('avc1'),
    fourcc('mp41'),
  );

  const mvhd = fullBox(
    'mvhd',
    0,
    0,
    u32(0),
    u32(0),
    u32(1000),
    u32(0), // times, timescale, duration
    u32(0x00010000),
    u16(0x0100),
    zeros(10), // rate, volume, reserved
    MATRIX,
    zeros(24),
    u32(track.id + 1), // pre_defined, next_track_ID
  );

  const tkhd = fullBox(
    'tkhd',
    0,
    0x000003, // enabled, in movie
    u32(0),
    u32(0),
    u32(track.id),
    u32(0),
    u32(0), // times, track_ID, reserved, duration
    zeros(8),
    u16(0),
    u16(0),
    u16(video ? 0 : 0x0100),
    u16(0), // layer, group, volume
    MATRIX,
    u32(video ? track.width * 65536 : 0),
    u32(video ? track.height * 65536 : 0),
  );

  const mdhd = fullBox(
    'mdhd',
    0,
    0,
    u32(0),
    u32(0),
    u32(track.timescale),
    u32(0),
    u16(0x55c4),
    u16(0),
  ); // 'und'
  const hdlr = fullBox(
    'hdlr',
    0,
    0,
    u32(0),
    fourcc(video ? 'vide' : 'soun'),
    zeros(12),
    [...(video ? 'VideoHandler' : 'SoundHandler')].map((c) => c.charCodeAt(0)),
    [0],
  );
  const mediaHeader = video ? fullBox('vmhd', 0, 1, zeros(8)) : fullBox('smhd', 0, 0, zeros(4));
  const dinf = box('dinf', fullBox('dref', 0, 0, u32(1), fullBox('url ', 0, 1)));
  const stbl = box(
    'stbl',
    fullBox('stsd', 0, 0, u32(1), sampleEntry(track)),
    fullBox('stts', 0, 0, u32(0)),
    fullBox('stsc', 0, 0, u32(0)),
    fullBox('stsz', 0, 0, u32(0), u32(0)),
    fullBox('stco', 0, 0, u32(0)),
  );
  const trak = box('trak', tkhd, box('mdia', mdhd, hdlr, box('minf', mediaHeader, dinf, stbl)));
  const mvex = box('mvex', fullBox('trex', 0, 0, u32(track.id), u32(1), u32(0), u32(0), u32(0)));

  return concatBytes([ftyp, box('moov', mvhd, trak, mvex)]);
}

const SYNC_SAMPLE_FLAGS = 0x02000000; // sample_depends_on = 2 (depends on nothing)
const NON_SYNC_SAMPLE_FLAGS = 0x01010000; // depends on others, is_non_sync_sample

/** One `moof` + `mdat` fragment. `baseDecodeTime` is in track timescale units. */
export function mediaSegment(
  sequence: number,
  track: TrackInfo,
  baseDecodeTime: number,
  samples: readonly Sample[],
): Uint8Array {
  const video = track.type === 'video';
  // data-offset, duration, size, and for video also flags and composition offset.
  const trunFlags = video ? 0x000f01 : 0x000301;
  const perSample = video ? 16 : 8;

  const build = (dataOffset: number) => {
    const entries: number[] = [];
    for (const s of samples) {
      entries.push(...u32(s.duration), ...u32(s.data.length));
      if (video) {
        entries.push(
          ...u32(s.keyframe ? SYNC_SAMPLE_FLAGS : NON_SYNC_SAMPLE_FLAGS),
          ...u32(s.compositionOffset),
        );
      }
    }
    const trun = fullBox('trun', 0, trunFlags, u32(samples.length), u32(dataOffset), entries);
    const tfhd = fullBox('tfhd', 0, 0x020000, u32(track.id)); // default-base-is-moof
    const tfdt = fullBox('tfdt', 1, 0, u64(baseDecodeTime));
    return box('moof', fullBox('mfhd', 0, 0, u32(sequence)), box('traf', tfhd, tfdt, trun));
  };

  // The data offset counts from the start of moof to the first sample in mdat
  // (past mdat's 8-byte header). moof's size does not depend on the offset's value.
  const moofSize = 88 + samples.length * perSample;
  const moof = build(moofSize + 8);

  return concatBytes([moof, box('mdat', concatBytes(samples.map((s) => s.data)))]);
}
