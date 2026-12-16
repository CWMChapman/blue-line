import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parsePlaylist } from '../../src/hls/playlist.ts';
import type { MasterPlaylist } from '../../src/hls/types.ts';
import { selectVariants, sniffFormat, splitCodecs } from '../../src/player/variants.ts';

const master = (name: string) =>
  parsePlaylist(
    readFileSync(join(process.cwd(), 'test/fixtures/hls', name), 'utf8'),
    'https://cdn.example.com/m.m3u8',
  ) as MasterPlaylist;

const chromeLike = (codec: string) => /^(avc1|mp4a)/.test(codec);

describe('splitCodecs', () => {
  it('separates video and audio codecs', () => {
    expect(splitCodecs(['avc1.640028', 'mp4a.40.2', 'ec-3', 'hvc1.2.4.L123'])).toEqual({
      video: ['avc1.640028', 'hvc1.2.4.L123'],
      audio: ['mp4a.40.2', 'ec-3'],
    });
  });
});

describe('selectVariants', () => {
  it('sorts by bandwidth, drops audio-only entries and picks the separate audio playlist', () => {
    const selection = selectVariants(master('master-demuxed.m3u8'), chromeLike);
    expect(selection.variants.map((v) => v.bandwidth)).toEqual([1201633, 4590333]);
    expect(selection.audio?.uri).toBe('https://cdn.example.com/audio/media.m3u8');
  });

  it('reports muxed audio when the default rendition has no URI', () => {
    const selection = selectVariants(master('master-muxed.m3u8'), chromeLike);
    expect(selection.variants).toHaveLength(2);
    expect(selection.audio).toBeNull();
  });

  it('drops variants with codecs the browser cannot play, and duplicates per audio group', () => {
    const playlist: MasterPlaylist = {
      type: 'master',
      variants: [
        {
          uri: 'https://x/v1.m3u8',
          bandwidth: 2,
          codecs: ['avc1.64001f', 'ac-3'],
          audioGroup: 'ac3',
        },
        {
          uri: 'https://x/v1.m3u8',
          bandwidth: 1,
          codecs: ['avc1.64001f', 'mp4a.40.2'],
          audioGroup: 'aac',
        },
        {
          uri: 'https://x/v2.m3u8',
          bandwidth: 3,
          codecs: ['avc1.640028', 'mp4a.40.2'],
          audioGroup: 'aac',
        },
      ],
      audio: [
        { groupId: 'ac3', name: 'AC3', default: true, autoselect: true, uri: 'https://x/ac3.m3u8' },
        { groupId: 'aac', name: 'AAC', default: true, autoselect: true, uri: 'https://x/aac.m3u8' },
      ],
    };
    const selection = selectVariants(playlist, chromeLike);
    expect(selection.variants.map((v) => v.uri)).toEqual([
      'https://x/v1.m3u8',
      'https://x/v2.m3u8',
    ]);
    expect(selection.audio?.name).toBe('AAC');
  });
});

describe('sniffFormat', () => {
  it('recognises transport streams, packed audio and fMP4', () => {
    const ts = new Uint8Array(376);
    ts[0] = 0x47;
    ts[188] = 0x47;
    expect(sniffFormat(ts)).toBe('ts');
    expect(sniffFormat(new Uint8Array([0x49, 0x44, 0x33, 4]))).toBe('aac');
    expect(sniffFormat(new Uint8Array([0xff, 0xf1, 0x50]))).toBe('aac');
    expect(sniffFormat(new Uint8Array([0, 0, 0, 24, 0x6d, 0x6f, 0x6f, 0x66]))).toBe('fmp4');
  });
});
