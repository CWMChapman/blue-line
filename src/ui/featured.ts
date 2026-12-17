/** A feed offered on the home screen, so nobody has to type its address with a remote. */
export interface FeaturedFeed {
  title: string;
  publisher: string;
  url: string;
  artworkUrl: string;
}

const ARTWORK = 'https://img.transistorcdn.com/';

/**
 * Video podcasts that publish HLS in `<podcast:alternateEnclosure>`, with
 * separate MPEG-TS video and audio renditions: the transmuxer's real-world path.
 */
export const FEATURED_FEEDS: readonly FeaturedFeed[] = [
  {
    title: 'AppStories',
    publisher: 'MacStories',
    url: 'https://feeds.transistor.fm/appstories',
    artworkUrl: `${ARTWORK}KCqiF7h_0G2PAjV1WKCxCGr-AJIDkxNj2uincNjxKc0/rs:fill:0:0:1/w:1400/h:1400/q:60/mb:500000/aHR0cHM6Ly9pbWct/dXBsb2FkLXByb2R1/Y3Rpb24udHJhbnNp/c3Rvci5mbS8yZjY0/ODQwZTYyMGYwODdm/ODEwMjk2YzQ2ZjUw/MDlhNi5wbmc.jpg`,
  },
  {
    title: 'MacStories Unwind',
    publisher: 'MacStories',
    url: 'https://feeds.transistor.fm/macstories-unwind',
    artworkUrl: `${ARTWORK}MalFYX5tLRpL3nmhB5tBKdupXfiUDMol2jJpPHQQlL4/rs:fill:0:0:1/w:1400/h:1400/q:60/mb:500000/aHR0cHM6Ly9pbWct/dXBsb2FkLXByb2R1/Y3Rpb24udHJhbnNp/c3Rvci5mbS9jYzMz/OWJhMzRiODA1NWNi/YzBhNjlmMDg5ZGZj/OGM4NS5wbmc.jpg`,
  },
  {
    title: 'NPC: Next Portable Console',
    publisher: 'MacStories',
    url: 'https://feeds.transistor.fm/npc-next-portable-console',
    artworkUrl: `${ARTWORK}rxnAaAcAsyBo5aTXG4ZXfBumeBfN4oqTxOI7AV9qGtg/rs:fill:0:0:1/w:1400/h:1400/q:60/mb:500000/aHR0cHM6Ly9pbWct/dXBsb2FkLXByb2R1/Y3Rpb24udHJhbnNp/c3Rvci5mbS9iMjEw/YjFmZmMyNGY2NDZh/OWE2MzUyNDdhNTcy/NDE5MS5wbmc.jpg`,
  },
];

/** Whether a feed has its own card, so it needs no place among the recent feeds. */
export function isFeatured(url: string): boolean {
  return FEATURED_FEEDS.some((feed) => feed.url === url);
}
