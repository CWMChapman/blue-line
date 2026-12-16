import type { Net } from '../net/net.ts';
import { parseFeed } from './parse.ts';
import { FeedError, type Feed } from './types.ts';

/** Fetches and parses a feed, going through the proxy if the host requires it. */
export async function loadFeed(url: string, net: Net, signal?: AbortSignal): Promise<Feed> {
  let target: URL;
  try {
    target = new URL(url.trim());
  } catch {
    throw new FeedError('That doesn’t look like a web address.');
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    throw new FeedError('Feed addresses start with http:// or https://.');
  }

  let response: Response;
  try {
    response = await net.fetch(target.href, signal ? { signal } : {});
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new FeedError(
      net.proxyBase
        ? 'Couldn’t reach the feed.'
        : 'Couldn’t reach the feed. Its host may not let browsers read it directly; run Blue Line locally with its proxy (npm run dev).',
    );
  }
  if (!response.ok) {
    throw new FeedError(`The feed server answered ${response.status}.`);
  }
  return parseFeed(await response.text(), target.href);
}
