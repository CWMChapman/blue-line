import { classifySource, pickBestSource } from './classify.ts';
import { parseDate, parseDuration } from './time.ts';
import { FeedError, type Episode, type EpisodeSource, type Feed } from './types.ts';

const ITUNES = 'http://www.itunes.com/dtds/podcast-1.0.dtd';
const PODCAST = 'https://podcastindex.org/namespace/1.0';

/** Direct children only, so an item's <title> is never confused with the channel's. */
function child(parent: Element, name: string, ns: string | null = null): Element | null {
  for (const el of Array.from(parent.children)) {
    if (el.localName === name && el.namespaceURI === ns) return el;
  }
  return null;
}

function children(parent: Element, name: string, ns: string | null = null): Element[] {
  return Array.from(parent.children).filter(
    (el) => el.localName === name && el.namespaceURI === ns,
  );
}

function text(parent: Element, name: string, ns: string | null = null): string {
  return child(parent, name, ns)?.textContent?.trim() ?? '';
}

function resolve(url: string | null | undefined, base: string): string | null {
  if (!url?.trim()) return null;
  try {
    return new URL(url.trim(), base).href;
  } catch {
    return null;
  }
}

function positiveNumber(value: string | null): number | undefined {
  if (!value || !/^\d+(\.\d+)?$/.test(value.trim())) return undefined;
  const n = Number(value);
  return n > 0 ? n : undefined;
}

/**
 * Feed descriptions are HTML. Parsing them into an inert document and taking
 * its text means scripts never run and markup is never rendered.
 */
export function htmlToText(html: string): string {
  if (!html) return '';
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script, style').forEach((el) => el.remove());
  return (doc.body.textContent ?? '').replace(/\s+/g, ' ').trim();
}

function artwork(parent: Element, base: string): string | null {
  const itunes = child(parent, 'image', ITUNES)?.getAttribute('href');
  if (itunes) return resolve(itunes, base);
  const image = child(parent, 'image');
  return image ? resolve(text(image, 'url'), base) : null;
}

function readSources(item: Element, base: string): EpisodeSource[] {
  const sources: EpisodeSource[] = [];

  for (const enclosure of children(item, 'enclosure')) {
    const url = resolve(enclosure.getAttribute('url'), base);
    if (!url) continue;
    const mimeType = enclosure.getAttribute('type') ?? '';
    const source: EpisodeSource = {
      url,
      mimeType,
      kind: classifySource(url, mimeType),
      origin: 'enclosure',
    };
    const length = positiveNumber(enclosure.getAttribute('length'));
    if (length !== undefined) source.length = length;
    sources.push(source);
  }

  for (const alternate of children(item, 'alternateEnclosure', PODCAST)) {
    const mimeType = alternate.getAttribute('type') ?? '';
    const bitrate = positiveNumber(alternate.getAttribute('bitrate'));
    const height = positiveNumber(alternate.getAttribute('height'));
    const length = positiveNumber(alternate.getAttribute('length'));
    const title = alternate.getAttribute('title');

    for (const sourceEl of children(alternate, 'source', PODCAST)) {
      const url = resolve(sourceEl.getAttribute('uri'), base);
      if (!url) continue;
      const source: EpisodeSource = {
        url,
        mimeType,
        kind: classifySource(url, mimeType),
        origin: 'alternate',
      };
      if (length !== undefined) source.length = length;
      if (bitrate !== undefined) source.bitrate = bitrate;
      if (height !== undefined) source.height = height;
      if (title) source.title = title;
      sources.push(source);
    }
  }
  return sources;
}

/** Parses an RSS 2.0 podcast feed, with the iTunes and Podcasting 2.0 namespaces. */
export function parseFeed(xml: string, feedUrl: string): Feed {
  if (!xml.trim()) throw new FeedError('The feed is empty.');

  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length > 0) {
    throw new FeedError('The feed is not valid XML.');
  }
  const root = doc.documentElement;
  const channel = root.localName === 'rss' ? child(root, 'channel') : null;
  if (!channel) throw new FeedError('This is not an RSS feed.');

  const channelArt = artwork(channel, feedUrl);

  const episodes = children(channel, 'item').map((item, index): Episode => {
    const sources = readSources(item, feedUrl);
    const description =
      text(item, 'description') || text(item, 'summary', ITUNES) || text(item, 'subtitle', ITUNES);
    return {
      id: text(item, 'guid') || sources[0]?.url || `item-${index}`,
      title: text(item, 'title'),
      published: parseDate(text(item, 'pubDate')),
      durationSeconds: parseDuration(text(item, 'duration', ITUNES)),
      descriptionHtml: description,
      artworkUrl: artwork(item, feedUrl) ?? channelArt,
      sources,
      best: pickBestSource(sources),
    };
  });

  return {
    url: feedUrl,
    title: text(channel, 'title'),
    description: htmlToText(text(channel, 'description') || text(channel, 'summary', ITUNES)),
    link: resolve(text(channel, 'link'), feedUrl),
    artworkUrl: channelArt,
    episodes,
  };
}
