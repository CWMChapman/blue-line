// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { htmlToText, parseFeed } from '../../src/feed/parse.ts';
import { FeedError } from '../../src/feed/types.ts';

const fixture = (name: string) =>
  readFileSync(join(process.cwd(), 'test/fixtures/feeds', name), 'utf8');

const FEED_URL = 'https://feeds.example.com/show/rss';

describe('parseFeed', () => {
  it('reads channel and items from an audio feed', () => {
    const feed = parseFeed(fixture('audio.xml'), FEED_URL);
    expect(feed).toMatchObject({
      url: FEED_URL,
      title: 'Example Audio Show',
      link: 'https://example.com/show',
      description: 'A show about examples.',
      artworkUrl: 'https://example.com/art.jpg',
    });
    expect(feed.episodes).toHaveLength(2);

    const [two, one] = feed.episodes;
    expect(two).toMatchObject({
      id: 'ep-2',
      title: 'Episode Two',
      durationSeconds: 3723,
      descriptionHtml: 'Second episode.',
      artworkUrl: 'https://example.com/art.jpg', // falls back to channel art
    });
    expect(two?.published?.toISOString()).toBe('2026-12-15T10:00:00.000Z');
    expect(two?.best).toEqual({
      url: 'https://cdn.example.com/ep2.mp3',
      mimeType: 'audio/mpeg',
      kind: 'audio',
      origin: 'enclosure',
      length: 12345,
    });
    expect(one?.artworkUrl).toBe('https://example.com/ep1.jpg');
  });

  it('prefers HLS from podcast:alternateEnclosure over the audio enclosure', () => {
    const [episode] = parseFeed(fixture('alternate-hls.xml'), FEED_URL).episodes;
    expect(episode?.sources).toHaveLength(2);
    expect(episode?.best).toEqual({
      url: 'https://cdn.example.com/vid1/master.m3u8',
      mimeType: 'application/x-mpegURL',
      kind: 'hls',
      origin: 'alternate',
      bitrate: 3402364,
      height: 1080,
      title: 'HD Video Stream',
    });
  });

  it('finds namespaced tags by URI, whatever the prefix', () => {
    const feed = parseFeed(fixture('other-prefixes.xml'), FEED_URL);
    expect(feed.artworkUrl).toBe('https://example.com/art.png');
    const [episode] = feed.episodes;
    expect(episode?.durationSeconds).toBe(300);
    expect(episode?.best?.url).toBe('https://feeds.example.com/show/media/ep.mp4');
    expect(episode?.best?.kind).toBe('video');
  });

  it('reads channel artwork from <image><url> and classifies MP4 enclosures', () => {
    const feed = parseFeed(fixture('video-mp4.xml'), FEED_URL);
    expect(feed.artworkUrl).toBe('https://example.com/channel.jpg');
    expect(feed.episodes[0]?.best?.kind).toBe('video');
  });

  it('copes with missing and bad fields', () => {
    const feed = parseFeed(fixture('missing-fields.xml'), FEED_URL);
    expect(feed.title).toBe('');
    const [untitled, noEnclosure, bad] = feed.episodes;
    expect(untitled).toMatchObject({
      id: 'https://cdn.example.com/a.mp3',
      title: '',
      published: null,
      durationSeconds: null,
    });
    expect(untitled?.best?.kind).toBe('audio'); // from the .mp3 extension
    expect(noEnclosure?.sources).toEqual([]);
    expect(noEnclosure?.best).toBeNull();
    expect(bad?.published).toBeNull();
    expect(bad?.sources[0]).toMatchObject({
      url: 'https://feeds.example.com/show/relative/b.pdf',
      kind: 'unsupported',
    });
    expect(bad?.sources[0]?.length).toBeUndefined();
    expect(bad?.best).toBeNull();
  });

  it('gives an id to items without guid or source', () => {
    const feed = parseFeed(fixture('missing-fields.xml'), FEED_URL);
    const ids = feed.episodes.map((episode) => episode.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('decodes CDATA and entities, and reduces HTML descriptions to text', () => {
    const feed = parseFeed(fixture('cdata.xml'), FEED_URL);
    expect(feed.title).toBe('Fish & Chips <Weekly>');
    const [episode] = feed.episodes;
    expect(episode?.title).toBe(`Tom & Jerry's "Show"`);
    expect(htmlToText(episode?.descriptionHtml ?? '')).toBe('Hello world & friends.');
    expect(episode?.best?.url).toBe('https://cdn.example.com/a.mp3?x=1&y=2');
  });

  it('rejects HTML pages and malformed XML with a FeedError', () => {
    expect(() => parseFeed(fixture('not-rss.html'), FEED_URL)).toThrow(FeedError);
    expect(() => parseFeed(fixture('malformed.xml'), FEED_URL)).toThrow(FeedError);
    expect(() => parseFeed('', FEED_URL)).toThrow(FeedError);
  });
});
