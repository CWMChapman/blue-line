import type { EpisodeSource, SourceKind } from './types.ts';

const HLS_TYPES = ['application/vnd.apple.mpegurl', 'application/x-mpegurl', 'audio/mpegurl'];
const VIDEO_TYPES = ['video/mp4', 'video/x-m4v', 'video/quicktime', 'video/webm'];

const EXTENSION_KINDS: Record<string, SourceKind> = {
  m3u8: 'hls',
  mp4: 'video',
  m4v: 'video',
  mov: 'video',
  webm: 'video',
  mp3: 'audio',
  m4a: 'audio',
  aac: 'audio',
  ogg: 'audio',
  opus: 'audio',
  wav: 'audio',
};

function extensionOf(url: string): string {
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    path = url.split(/[?#]/)[0] ?? '';
  }
  const dot = path.lastIndexOf('.');
  return dot === -1 ? '' : path.slice(dot + 1).toLowerCase();
}

/** Works out what kind of media a feed link points at. */
export function classifySource(url: string, mimeType: string): SourceKind {
  const type = mimeType.toLowerCase().split(';')[0]?.trim() ?? '';
  const byExtension = EXTENSION_KINDS[extensionOf(url)];

  // `.m3u8` is unambiguous, whatever the server says the type is.
  if (byExtension === 'hls' || HLS_TYPES.includes(type)) return 'hls';
  if (VIDEO_TYPES.includes(type)) return 'video';
  if (type.startsWith('audio/')) return 'audio';
  if (type.startsWith('video/')) return 'video';
  return byExtension ?? 'unsupported';
}

const RANK: Record<SourceKind, number> = { hls: 3, video: 2, audio: 1, unsupported: 0 };

/** Chooses what to play: HLS > video > audio, and the larger rendition within a kind. */
export function pickBestSource(sources: readonly EpisodeSource[]): EpisodeSource | null {
  let best: EpisodeSource | null = null;
  for (const source of sources) {
    if (source.kind === 'unsupported') continue;
    if (!best) {
      best = source;
      continue;
    }
    const rank = RANK[source.kind] - RANK[best.kind];
    if (rank > 0 || (rank === 0 && (source.height ?? 0) > (best.height ?? 0))) best = source;
  }
  return best;
}
