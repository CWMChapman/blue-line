import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseAttributes, parsePlaylist } from '../../src/hls/playlist.ts';
import { PlaylistError, type MasterPlaylist, type MediaPlaylist } from '../../src/hls/types.ts';

const fixture = (name: string) =>
  readFileSync(join(process.cwd(), 'test/fixtures/hls', name), 'utf8');

const BASE = 'https://cdn.example.com/show/ep1/master.m3u8';

function master(name: string): MasterPlaylist {
  const playlist = parsePlaylist(fixture(name), BASE);
  if (playlist.type !== 'master') throw new Error('expected a master playlist');
  return playlist;
}

function media(name: string, base = BASE): MediaPlaylist {
  const playlist = parsePlaylist(fixture(name), base);
  if (playlist.type !== 'media') throw new Error('expected a media playlist');
  return playlist;
}

describe('parseAttributes', () => {
  it('handles quoted values containing commas, and bare values', () => {
    expect(
      parseAttributes(
        'BANDWIDTH=100,CODECS="avc1.640028,mp4a.40.2",RESOLUTION=1920x1080,NAME="A, B"',
      ),
    ).toEqual({
      BANDWIDTH: '100',
      CODECS: 'avc1.640028,mp4a.40.2',
      RESOLUTION: '1920x1080',
      NAME: 'A, B',
    });
  });

  it('ignores stray whitespace between attributes', () => {
    expect(parseAttributes('A=1, B="x"')).toEqual({ A: '1', B: 'x' });
  });
});

describe('master playlists', () => {
  it('reads variants with their attributes, resolving URIs', () => {
    const playlist = master('master-demuxed.m3u8');
    expect(playlist.variants).toHaveLength(3);
    expect(playlist.variants[0]).toEqual({
      uri: 'https://cdn.example.com/show/ep1/video/1080p/media.m3u8',
      bandwidth: 4590333,
      averageBandwidth: 3402364,
      codecs: ['avc1.640028', 'mp4a.40.2'],
      resolution: { width: 1920, height: 1080 },
      frameRate: 30,
      audioGroup: 'aud',
    });
    expect(playlist.variants[1]?.uri).toBe('https://other.example.com/video/480p/media.m3u8');
    expect(playlist.variants[1]?.frameRate).toBe(29.97);
    expect(playlist.variants[2]).toEqual({
      uri: 'https://cdn.example.com/show/ep1/audio/media.m3u8',
      bandwidth: 162870,
      codecs: ['mp4a.40.2'],
      audioGroup: 'aud',
    });
  });

  it('reads audio renditions and skips other media types and I-frame playlists', () => {
    const playlist = master('master-demuxed.m3u8');
    expect(playlist.audio).toEqual([
      {
        groupId: 'aud',
        name: 'English Stereo',
        language: 'en',
        default: true,
        autoselect: true,
        channels: '2',
        uri: 'https://cdn.example.com/show/ep1/audio/media.m3u8',
      },
    ]);
  });

  it('keeps renditions without a URI (audio muxed into the variant)', () => {
    const playlist = master('master-muxed.m3u8');
    expect(playlist.audio[0]).toEqual({
      groupId: 'bipbop_audio',
      name: 'BipBop Audio 1',
      language: 'eng',
      default: true,
      autoselect: true,
    });
    expect(playlist.audio[1]?.uri).toBe(
      'https://cdn.example.com/show/ep1/alternate_audio_aac/prog_index.m3u8',
    );
    expect(playlist.variants[0]?.codecs).toEqual(['mp4a.40.2', 'avc1.4d400d']);
  });
});

describe('media playlists', () => {
  it('reads segments with running start times and sequence numbers', () => {
    const playlist = media('media-ts.m3u8', 'https://cdn.example.com/video/media.m3u8');
    expect(playlist).toMatchObject({
      targetDuration: 6,
      mediaSequence: 0,
      playlistType: 'VOD',
      endList: true,
    });
    expect(playlist.totalDuration).toBeCloseTo(15.512);
    expect(playlist.segments.map((s) => [s.uri, s.start, s.duration, s.sequence])).toEqual([
      ['https://cdn.example.com/video/seg000.ts', 0, 6.006, 0],
      ['https://cdn.example.com/video/seg001.ts', 6.006, 6.006, 1],
      ['https://cdn.example.com/video/seg002.ts', 12.012, 3.5, 2],
    ]);
    expect(playlist.segments[0]?.init).toBeUndefined();
  });

  it('reads EXT-X-MAP and byte ranges, continuing an offset-less range', () => {
    const playlist = media('media-fmp4-byterange.m3u8');
    const init = {
      uri: 'https://cdn.example.com/show/ep1/main.mp4',
      byteRange: { offset: 0, length: 719 },
    };
    expect(playlist.mediaSequence).toBe(1);
    expect(playlist.segments.map((s) => [s.sequence, s.byteRange, s.init])).toEqual([
      [1, { offset: 719, length: 1508000 }, init],
      [2, { offset: 1508719, length: 1510244 }, init],
      [3, { offset: 5000000, length: 1000 }, init],
    ]);
  });

  it('refuses encrypted playlists', () => {
    expect(() => parsePlaylist(fixture('media-encrypted.m3u8'), BASE)).toThrow(/encrypt/i);
  });

  it('marks discontinuities', () => {
    const playlist = parsePlaylist(
      '#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\na.ts\n#EXT-X-DISCONTINUITY\n#EXTINF:4,\nb.ts\n',
      BASE,
    ) as MediaPlaylist;
    expect(playlist.segments.map((s) => s.discontinuity)).toEqual([false, true]);
    expect(playlist.endList).toBe(false);
  });

  it('accepts CRLF line endings and a BOM', () => {
    const playlist = parsePlaylist(
      '﻿#EXTM3U\r\n#EXT-X-TARGETDURATION:4\r\n#EXTINF:4,\r\na.ts\r\n#EXT-X-ENDLIST\r\n',
      BASE,
    ) as MediaPlaylist;
    expect(playlist.segments[0]?.uri).toBe('https://cdn.example.com/show/ep1/a.ts');
  });
});

describe('errors', () => {
  it('rejects text that is not a playlist', () => {
    expect(() => parsePlaylist('<html></html>', BASE)).toThrow(PlaylistError);
  });

  it('rejects a segment without EXTINF', () => {
    expect(() => parsePlaylist('#EXTM3U\n#EXT-X-TARGETDURATION:4\na.ts\n', BASE)).toThrow(
      PlaylistError,
    );
  });

  it('rejects a variant without BANDWIDTH', () => {
    expect(() => parsePlaylist('#EXTM3U\n#EXT-X-STREAM-INF:CODECS="avc1"\na.m3u8\n', BASE)).toThrow(
      PlaylistError,
    );
  });
});
