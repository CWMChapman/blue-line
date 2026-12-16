export interface RecentFeed {
  url: string;
  title: string;
  artworkUrl: string | null;
}

const KEY = 'blue-line:recent-feeds';
const MAX = 6;

/** Recently opened feeds, newest first. Storage may be unavailable; that is fine. */
export function loadRecent(): RecentFeed[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is RecentFeed =>
        typeof item === 'object' && item !== null && typeof (item as RecentFeed).url === 'string',
    );
  } catch {
    return [];
  }
}

export function saveRecent(feed: RecentFeed): void {
  try {
    const list = [feed, ...loadRecent().filter((item) => item.url !== feed.url)].slice(0, MAX);
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    // Private mode or storage disabled: recent feeds are a convenience only.
  }
}
