export type Locale = 'en' | 'da';

const en = {
  appName: 'Blue Line',
  tagline: 'Podcasts, the way a TV would play them.',
  feedLabel: 'Podcast feed address',
  feedPlaceholder: 'https://…/feed.xml',
  feedEditHint: 'Press OK to type an address.',
  open: 'Open',
  loading: 'Loading…',
  tryThese: 'Try',
  recent: 'Recent',
  demoTitle: 'Blue Line demo',
  demoDescription: 'Apple’s HLS test streams: fMP4, MPEG-TS and packed audio.',
  episodes: (n: number, formatted: string) => (n === 1 ? '1 episode' : `${formatted} episodes`),
  episodeOf: (i: string, n: string) => `Episode ${i} of ${n}`,
  kindHls: 'HLS video',
  kindVideo: 'Video',
  kindAudio: 'Audio',
  kindUnsupported: 'Not playable',
  backHint: 'Back',
  playHint: 'OK to play',
  playerHints: 'OK play/pause · ◀ ▶ seek · ▲ show · I stats · Back to list',
  stats: 'Playback stats',
  errorTitle: 'Something went wrong',
  errorBack: 'Press Back to return.',
  nothingPlayable: 'This episode has no media Blue Line can play.',
  untitled: 'Untitled',
  paused: 'Paused',
  playing: 'Playing',
};

export type Strings = typeof en;

const da: Strings = {
  appName: 'Blue Line',
  tagline: 'Podcasts, som et tv ville afspille dem.',
  feedLabel: 'Adresse på podcast-feed',
  feedPlaceholder: 'https://…/feed.xml',
  feedEditHint: 'Tryk OK for at skrive en adresse.',
  open: 'Åbn',
  loading: 'Indlæser…',
  tryThese: 'Prøv',
  recent: 'Senest',
  demoTitle: 'Blue Line-demo',
  demoDescription: 'Apples HLS-teststreams: fMP4, MPEG-TS og pakket lyd.',
  episodes: (n: number, formatted: string) => (n === 1 ? '1 afsnit' : `${formatted} afsnit`),
  episodeOf: (i: string, n: string) => `Afsnit ${i} af ${n}`,
  kindHls: 'HLS-video',
  kindVideo: 'Video',
  kindAudio: 'Lyd',
  kindUnsupported: 'Kan ikke afspilles',
  backHint: 'Tilbage',
  playHint: 'OK for at afspille',
  playerHints: 'OK afspil/pause · ◀ ▶ spol · ▲ vis · I statistik · Tilbage til listen',
  stats: 'Afspilningsstatistik',
  errorTitle: 'Noget gik galt',
  errorBack: 'Tryk Tilbage for at vende tilbage.',
  nothingPlayable: 'Dette afsnit har intet medie, Blue Line kan afspille.',
  untitled: 'Uden titel',
  paused: 'Sat på pause',
  playing: 'Afspiller',
};

const STRINGS: Record<Locale, Strings> = { en, da };

/** `?lang=` wins, then the browser's preferred languages; English otherwise. */
export function pickLocale(search: string, languages: readonly string[]): Locale {
  const param = new URLSearchParams(search).get('lang');
  if (param === 'da' || param === 'en') return param;
  for (const language of languages) {
    const base = language.toLowerCase().split('-')[0];
    if (base === 'da') return 'da';
    if (base === 'en') return 'en';
  }
  return 'en';
}

export function strings(locale: Locale): Strings {
  return STRINGS[locale];
}
