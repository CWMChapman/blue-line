import {
  PlaylistError,
  type AudioRendition,
  type ByteRange,
  type InitSegment,
  type MasterPlaylist,
  type MediaPlaylist,
  type Playlist,
  type Segment,
  type Variant,
} from './types.ts';

/**
 * Parses an attribute list such as `BANDWIDTH=1,CODECS="a,b"` (RFC 8216 §4.2).
 * Quoted strings may contain commas, so a regex scan is used rather than split.
 */
export function parseAttributes(text: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  const pattern = /\s*([A-Z0-9-]+)=("[^"]*"|[^,]*)\s*(?:,|$)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null && match[0] !== '') {
    const [, key, raw] = match;
    if (key === undefined || raw === undefined) continue;
    attributes[key] = raw.startsWith('"') ? raw.slice(1, -1) : raw.trim();
  }
  return attributes;
}

function resolve(uri: string, base: string): string {
  return new URL(uri, base).href;
}

function tagValue(line: string): string {
  const colon = line.indexOf(':');
  return colon === -1 ? '' : line.slice(colon + 1);
}

/** `<length>[@<offset>]`; without an offset the range follows the previous one. */
function parseByteRange(text: string, previousEnd: number | undefined): ByteRange {
  const [lengthText, offsetText] = text.trim().split('@');
  const length = Number(lengthText);
  const offset = offsetText !== undefined ? Number(offsetText) : previousEnd;
  if (!Number.isFinite(length) || offset === undefined || !Number.isFinite(offset)) {
    throw new PlaylistError(`Bad byte range: ${text}`);
  }
  return { offset, length };
}

function parseMaster(lines: string[], base: string): MasterPlaylist {
  const variants: Variant[] = [];
  const audio: AudioRendition[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';

    if (line.startsWith('#EXT-X-MEDIA:')) {
      const attrs = parseAttributes(tagValue(line));
      if (attrs.TYPE !== 'AUDIO') continue;
      const rendition: AudioRendition = {
        groupId: attrs['GROUP-ID'] ?? '',
        name: attrs.NAME ?? '',
        default: attrs.DEFAULT === 'YES',
        autoselect: attrs.AUTOSELECT === 'YES',
      };
      if (attrs.LANGUAGE) rendition.language = attrs.LANGUAGE;
      if (attrs.CHANNELS) rendition.channels = attrs.CHANNELS;
      if (attrs.URI) rendition.uri = resolve(attrs.URI, base);
      audio.push(rendition);
    } else if (line.startsWith('#EXT-X-STREAM-INF:')) {
      const attrs = parseAttributes(tagValue(line));
      const bandwidth = Number(attrs.BANDWIDTH);
      if (!attrs.BANDWIDTH || !Number.isFinite(bandwidth)) {
        throw new PlaylistError('EXT-X-STREAM-INF without BANDWIDTH');
      }
      // The URI is the next line that is neither blank nor a tag.
      let uri: string | undefined;
      while (++i < lines.length) {
        const next = lines[i] ?? '';
        if (next && !next.startsWith('#')) {
          uri = next;
          break;
        }
      }
      if (!uri) throw new PlaylistError('EXT-X-STREAM-INF without a URI');

      const variant: Variant = {
        uri: resolve(uri, base),
        bandwidth,
        codecs: attrs.CODECS ? attrs.CODECS.split(',').map((c) => c.trim()) : [],
      };
      if (attrs['AVERAGE-BANDWIDTH']) variant.averageBandwidth = Number(attrs['AVERAGE-BANDWIDTH']);
      const resolution = /^(\d+)x(\d+)$/.exec(attrs.RESOLUTION ?? '');
      if (resolution) {
        variant.resolution = { width: Number(resolution[1]), height: Number(resolution[2]) };
      }
      if (attrs['FRAME-RATE']) variant.frameRate = Number(attrs['FRAME-RATE']);
      if (attrs.AUDIO) variant.audioGroup = attrs.AUDIO;
      variants.push(variant);
    }
    // EXT-X-I-FRAME-STREAM-INF, SESSION-DATA and others are not needed.
  }
  return { type: 'master', variants, audio };
}

function parseMedia(lines: string[], base: string): MediaPlaylist {
  const playlist: MediaPlaylist = {
    type: 'media',
    targetDuration: 0,
    mediaSequence: 0,
    endList: false,
    totalDuration: 0,
    segments: [],
  };

  let duration: number | null = null;
  let byteRange: ByteRange | undefined;
  let init: InitSegment | undefined;
  let discontinuity = false;
  // An offset-less EXT-X-BYTERANGE continues from the previous range of the same resource.
  const rangeEnds = new Map<string, number>();
  let pendingRangeText: string | null = null;

  for (const line of lines) {
    if (!line) continue;
    if (line.startsWith('#')) {
      if (line.startsWith('#EXT-X-TARGETDURATION:')) {
        playlist.targetDuration = Number(tagValue(line));
      } else if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
        playlist.mediaSequence = Number(tagValue(line));
      } else if (line.startsWith('#EXT-X-PLAYLIST-TYPE:')) {
        const type = tagValue(line).trim();
        if (type === 'VOD' || type === 'EVENT') playlist.playlistType = type;
      } else if (line.startsWith('#EXTINF:')) {
        duration = Number(tagValue(line).split(',')[0]);
        if (!Number.isFinite(duration)) throw new PlaylistError(`Bad EXTINF: ${line}`);
      } else if (line.startsWith('#EXT-X-BYTERANGE:')) {
        pendingRangeText = tagValue(line);
      } else if (line.startsWith('#EXT-X-MAP:')) {
        const attrs = parseAttributes(tagValue(line));
        if (!attrs.URI) throw new PlaylistError('EXT-X-MAP without URI');
        init = { uri: resolve(attrs.URI, base) };
        if (attrs.BYTERANGE) init.byteRange = parseByteRange(attrs.BYTERANGE, 0);
      } else if (line.startsWith('#EXT-X-KEY:')) {
        const method = parseAttributes(tagValue(line)).METHOD;
        if (method && method !== 'NONE') {
          throw new PlaylistError('Encrypted streams are not supported.');
        }
      } else if (line === '#EXT-X-DISCONTINUITY') {
        discontinuity = true;
      } else if (line === '#EXT-X-ENDLIST') {
        playlist.endList = true;
      }
      continue;
    }

    // A URI line: the segment the preceding tags describe.
    if (duration === null) throw new PlaylistError(`Segment without EXTINF: ${line}`);
    const uri = resolve(line, base);
    if (pendingRangeText !== null) {
      byteRange = parseByteRange(pendingRangeText, rangeEnds.get(uri));
      rangeEnds.set(uri, byteRange.offset + byteRange.length);
    }

    const segment: Segment = {
      uri,
      duration,
      start: playlist.totalDuration,
      sequence: playlist.mediaSequence + playlist.segments.length,
      discontinuity,
    };
    if (byteRange) segment.byteRange = byteRange;
    if (init) segment.init = init;
    playlist.segments.push(segment);
    playlist.totalDuration += duration;

    duration = null;
    byteRange = undefined;
    pendingRangeText = null;
    discontinuity = false;
  }
  return playlist;
}

/** Parses a master or media playlist. URIs are resolved against `baseUrl`. */
export function parsePlaylist(text: string, baseUrl: string): Playlist {
  const lines = text
    .replace(/^\u{FEFF}/u, '') // byte order mark
    .split(/\r?\n/)
    .map((line) => line.trim());
  if (lines[0] !== '#EXTM3U') throw new PlaylistError('Not an HLS playlist.');

  const isMaster = lines.some((line) => line.startsWith('#EXT-X-STREAM-INF:'));
  return isMaster ? parseMaster(lines, baseUrl) : parseMedia(lines, baseUrl);
}
