// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { loadFeed } from '../../src/feed/load.ts';
import { FeedError } from '../../src/feed/types.ts';
import { Net } from '../../src/net/net.ts';

const RSS = `<?xml version="1.0"?><rss version="2.0"><channel><title>T</title>
  <item><title>A</title><enclosure url="https://x/a.mp3" type="audio/mpeg"/></item></channel></rss>`;

const corsError = () => new TypeError('Failed to fetch');

describe('Net', () => {
  it('fetches directly when that works', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response('ok'));
    const net = new Net({ proxyBase: '/proxy', fetch });
    await net.fetch('https://a.example/x');
    expect(fetch).toHaveBeenCalledWith('https://a.example/x', {});
  });

  it('retries through the proxy on a CORS-style failure and remembers the origin', async () => {
    const fetch = vi.fn().mockRejectedValueOnce(corsError()).mockResolvedValue(new Response('ok'));
    const net = new Net({ proxyBase: '/proxy', fetch });

    await net.fetch('https://a.example/one');
    await net.fetch('https://a.example/two');
    await net.fetch('https://b.example/three');

    expect(fetch.mock.calls.map((call) => call[0])).toEqual([
      'https://a.example/one',
      '/proxy?url=https%3A%2F%2Fa.example%2Fone',
      '/proxy?url=https%3A%2F%2Fa.example%2Ftwo',
      'https://b.example/three',
    ]);
    expect(net.usesProxyFor('https://a.example/z')).toBe(true);
  });

  it('does not retry aborted requests', async () => {
    const fetch = vi.fn().mockRejectedValue(new DOMException('aborted', 'AbortError'));
    const net = new Net({ proxyBase: '/proxy', fetch });
    await expect(net.fetch('https://a.example/x')).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('rethrows when there is no proxy', async () => {
    const fetch = vi.fn().mockRejectedValue(corsError());
    const net = new Net({ proxyBase: null, fetch });
    await expect(net.fetch('https://a.example/x')).rejects.toBeInstanceOf(TypeError);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe('loadFeed', () => {
  it('fetches and parses a feed', async () => {
    const net = new Net({ proxyBase: null, fetch: vi.fn().mockResolvedValue(new Response(RSS)) });
    const feed = await loadFeed(' https://a.example/rss ', net);
    expect(feed.title).toBe('T');
    expect(feed.url).toBe('https://a.example/rss');
    expect(feed.episodes).toHaveLength(1);
  });

  it('rejects addresses that are not http(s)', async () => {
    const net = new Net({ proxyBase: null, fetch: vi.fn() });
    await expect(loadFeed('nonsense', net)).rejects.toBeInstanceOf(FeedError);
    await expect(loadFeed('ftp://a.example/rss', net)).rejects.toBeInstanceOf(FeedError);
  });

  it('reports HTTP errors', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response('no', { status: 404 }));
    const net = new Net({ proxyBase: null, fetch });
    await expect(loadFeed('https://a.example/rss', net)).rejects.toThrow('404');
  });

  it('explains the proxy when a feed cannot be read without one', async () => {
    const net = new Net({ proxyBase: null, fetch: vi.fn().mockRejectedValue(corsError()) });
    await expect(loadFeed('https://a.example/rss', net)).rejects.toThrow('npm run dev');
  });
});
