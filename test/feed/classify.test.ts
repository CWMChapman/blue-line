import { describe, expect, it } from 'vitest';
import { classifySource, pickBestSource } from '../../src/feed/classify.ts';
import type { EpisodeSource } from '../../src/feed/types.ts';

describe('classifySource', () => {
  it.each([
    ['https://x/a.m3u8', 'application/vnd.apple.mpegurl', 'hls'],
    ['https://x/a', 'application/x-mpegURL', 'hls'],
    ['https://x/a', 'APPLICATION/VND.APPLE.MPEGURL', 'hls'],
    ['https://x/a.mp4', 'video/mp4', 'video'],
    ['https://x/a.m4v', 'video/x-m4v', 'video'],
    ['https://x/a.mov', 'video/quicktime', 'video'],
    ['https://x/a.mp3', 'audio/mpeg', 'audio'],
    ['https://x/a.m4a', 'audio/x-m4a', 'audio'],
    ['https://x/a.pdf', 'application/pdf', 'unsupported'],
  ] as const)('%s (%s) is %s', (url, type, kind) => {
    expect(classifySource(url, type)).toBe(kind);
  });

  it.each([
    ['https://x/path/master.m3u8?token=1', 'hls'],
    ['https://x/a.MP4', 'video'],
    ['https://x/a.mp3#t=10', 'audio'],
    ['https://x/a.m4a', 'audio'],
    ['https://x/a', 'unsupported'],
  ] as const)('falls back to the extension of %s', (url, kind) => {
    expect(classifySource(url, '')).toBe(kind);
  });

  it('trusts the extension over a generic type', () => {
    expect(classifySource('https://x/a.m3u8', 'application/octet-stream')).toBe('hls');
  });
});

describe('pickBestSource', () => {
  const src = (kind: EpisodeSource['kind'], extra: Partial<EpisodeSource> = {}): EpisodeSource => ({
    url: `https://x/${kind}`,
    mimeType: '',
    kind,
    origin: 'enclosure',
    ...extra,
  });

  it('prefers HLS, then video, then audio', () => {
    expect(pickBestSource([src('audio'), src('video'), src('hls')])?.kind).toBe('hls');
    expect(pickBestSource([src('audio'), src('video')])?.kind).toBe('video');
    expect(pickBestSource([src('unsupported'), src('audio')])?.kind).toBe('audio');
  });

  it('prefers the larger video when there are several', () => {
    const best = pickBestSource([
      src('video', { url: 'small', height: 480 }),
      src('video', { url: 'big', height: 1080 }),
    ]);
    expect(best?.url).toBe('big');
  });

  it('returns null when nothing is playable', () => {
    expect(pickBestSource([src('unsupported')])).toBeNull();
    expect(pickBestSource([])).toBeNull();
  });
});
