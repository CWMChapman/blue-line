export type SourceKind = 'hls' | 'video' | 'audio' | 'unsupported';

export interface EpisodeSource {
  url: string;
  mimeType: string;
  kind: SourceKind;
  /** Where in the feed the source came from. */
  origin: 'enclosure' | 'alternate';
  length?: number;
  bitrate?: number;
  height?: number;
  title?: string;
}

export interface Episode {
  /** The item's guid, or its first source URL when there is no guid. */
  id: string;
  title: string;
  published: Date | null;
  durationSeconds: number | null;
  /**
   * The feed's description markup, unrendered. Convert with `htmlToText` when
   * shown: doing it for every item up front is slow on big feeds.
   */
  descriptionHtml: string;
  artworkUrl: string | null;
  sources: EpisodeSource[];
  best: EpisodeSource | null;
}

export interface Feed {
  url: string;
  title: string;
  /** Plain text. */
  description: string;
  link: string | null;
  artworkUrl: string | null;
  episodes: Episode[];
}

export class FeedError extends Error {
  override name = 'FeedError';
}
