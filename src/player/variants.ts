import type { AudioRendition, MasterPlaylist, Variant } from '../hls/types.ts';

export type SegmentFormat = 'fmp4' | 'ts' | 'aac';

const VIDEO_CODEC = /^(avc[13]|hvc1|hev1|av01|vp09|vp8)/i;
const AUDIO_CODEC = /^(mp4a|ac-3|ec-3|opus|flac)/i;

export function splitCodecs(codecs: readonly string[]): { video: string[]; audio: string[] } {
  return {
    video: codecs.filter((c) => VIDEO_CODEC.test(c)),
    audio: codecs.filter((c) => AUDIO_CODEC.test(c)),
  };
}

export interface Selection {
  /** Playable variants, lowest bandwidth first, all sharing one audio group. */
  variants: Variant[];
  /** A separate audio playlist, or null when audio is muxed into the variants. */
  audio: AudioRendition | null;
}

/**
 * Chooses which variants to play. Drops ones the browser cannot decode (for
 * example AC-3 audio in Chrome) and duplicates that differ only by audio
 * group, then picks the audio rendition for the remaining group.
 */
export function selectVariants(
  master: MasterPlaylist,
  isSupported: (codec: string, kind: 'video' | 'audio') => boolean,
): Selection {
  const playable = master.variants.filter((variant) => {
    const { video, audio } = splitCodecs(variant.codecs);
    return (
      video.every((c) => isSupported(c, 'video')) && audio.every((c) => isSupported(c, 'audio'))
    );
  });

  // Prefer the audio group of the first playable variant with video.
  const withVideo = playable.find((v) => splitCodecs(v.codecs).video.length > 0 || v.resolution);
  const group = (withVideo ?? playable[0])?.audioGroup;
  const seen = new Set<string>();
  const variants = playable
    .filter((v) => v.audioGroup === group)
    // Audio-only variants (like a 160 kbps "audio" entry in a video ladder) are not renditions to switch to.
    .filter(
      (v) => !withVideo || splitCodecs(v.codecs).video.length > 0 || v.resolution !== undefined,
    )
    .filter((v) => (seen.has(v.uri) ? false : (seen.add(v.uri), true)))
    .sort((a, b) => a.bandwidth - b.bandwidth);

  const renditions = master.audio.filter((a) => a.groupId === group);
  const chosen =
    renditions.find((a) => a.default) ?? renditions.find((a) => a.autoselect) ?? renditions[0];
  return { variants, audio: chosen?.uri ? chosen : null };
}

/** Recognises a segment by its first bytes, whatever its URL says. */
export function sniffFormat(data: Uint8Array): SegmentFormat {
  if (data[0] === 0x47 && (data.length < 189 || data[188] === 0x47)) return 'ts';
  // Packed audio: an ID3 tag, or an ADTS sync word.
  if (data[0] === 0x49 && data[1] === 0x44 && data[2] === 0x33) return 'aac';
  if (data[0] === 0xff && ((data[1] ?? 0) & 0xf6) === 0xf0) return 'aac';
  return 'fmp4';
}
