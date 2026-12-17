import type { Episode, EpisodeSource, Feed } from '../../feed/types.ts';
import { HlsPlayer, canUseMse, type PlayerStats } from '../../player/hls-player.ts';
import type { Context, Screen } from '../app.ts';
import { artwork, el } from '../dom.ts';
import { formatBitrate, formatClock, formatCount } from '../format.ts';
import type { Action } from '../keys.ts';

const SEEK_BACK = 10;
const SEEK_FORWARD = 30;
const OVERLAY_TIMEOUT = 4000;

type Mode = 'mse' | 'native-hls' | 'native-video' | 'native-audio';

const MODE_LABELS: Record<Mode, string> = {
  mse: 'MSE (Blue Line player)',
  'native-hls': 'Native HLS (browser)',
  'native-video': 'Native <video>',
  'native-audio': 'Native audio',
};

export class PlayerScreen implements Screen {
  readonly element: HTMLElement;
  private readonly ctx: Context;
  private readonly episode: Episode;
  private readonly video: HTMLVideoElement;
  private readonly overlay: HTMLElement;
  private readonly played: HTMLElement;
  private readonly buffered: HTMLElement;
  private readonly time: HTMLElement;
  private readonly state: HTMLElement;
  private readonly statsPanel: HTMLElement;
  private readonly errorPanel: HTMLElement;
  private readonly mode: Mode;
  private player: HlsPlayer | null = null;
  private hideTimer: ReturnType<typeof setTimeout> | null = null;
  private refreshTimer: ReturnType<typeof setInterval> | null = null;

  constructor(ctx: Context, feed: Feed, episode: Episode, source: EpisodeSource) {
    this.ctx = ctx;
    this.episode = episode;
    const { t } = ctx;

    this.video = el('video', { class: 'video', attrs: { playsinline: '', preload: 'auto' } });
    this.played = el('div', { class: 'progress-played' });
    this.buffered = el('div', { class: 'progress-buffered' });
    this.time = el('span', { class: 'time', text: '0:00' });
    this.state = el('span', { class: 'play-state' });
    this.statsPanel = el('dl', { class: 'stats', attrs: { 'aria-label': t.stats } });
    this.statsPanel.hidden = true;
    this.errorPanel = el('div', { class: 'player-error', attrs: { role: 'alert' } });
    this.errorPanel.hidden = true;

    this.overlay = el('div', { class: 'overlay' }, [
      el('p', { class: 'overlay-show', text: feed.title }),
      el('h1', { class: 'overlay-title', text: episode.title || t.untitled }),
      el(
        'div',
        {
          class: 'progress',
          attrs: { role: 'progressbar', 'aria-label': episode.title, 'aria-valuemin': '0' },
        },
        [this.buffered, this.played],
      ),
      el('div', { class: 'overlay-row' }, [this.state, this.time]),
      el('p', { class: 'hints', text: t.playerHints }),
    ]);

    this.mode =
      source.kind === 'hls'
        ? canUseMse()
          ? 'mse'
          : 'native-hls'
        : source.kind === 'video'
          ? 'native-video'
          : 'native-audio';

    this.element = el(
      'section',
      { class: 'screen player', attrs: { 'aria-label': episode.title } },
      [
        this.video,
        this.mode === 'native-audio' && artwork(episode.artworkUrl, 'audio-art'),
        this.overlay,
        this.statsPanel,
        this.errorPanel,
      ],
    );

    this.video.addEventListener('play', () => this.updateState());
    this.video.addEventListener('pause', () => this.updateState());
    this.video.addEventListener('timeupdate', () => this.updateProgress());
    this.video.addEventListener('error', () => {
      if (this.mode !== 'mse')
        this.showError(this.video.error?.message || 'The browser could not play this file.');
    });

    this.start(source);
  }

  show(): void {
    this.element.tabIndex = -1;
    this.element.focus();
    this.showOverlay();
    this.ctx.app.announce(`${this.ctx.t.playing}: ${this.episode.title}`);
  }

  destroy(): void {
    if (this.hideTimer) clearTimeout(this.hideTimer);
    if (this.refreshTimer) clearInterval(this.refreshTimer);
    if (this.player) this.player.destroy();
    else {
      this.video.removeAttribute('src');
      this.video.load();
    }
  }

  handle(action: Action): boolean {
    this.showOverlay();
    switch (action) {
      case 'ok':
      case 'playPause':
        this.togglePlay();
        return true;
      case 'play':
        void this.video.play();
        return true;
      case 'pause':
        this.video.pause();
        return true;
      case 'left':
      case 'rewind':
        this.seekBy(-SEEK_BACK);
        return true;
      case 'right':
      case 'fastForward':
        this.seekBy(SEEK_FORWARD);
        return true;
      case 'info':
      case 'up': // a D-pad key, for remotes without Info
        this.statsPanel.hidden = !this.statsPanel.hidden;
        this.renderStats();
        return true;
      case 'down':
        return true;
      case 'back':
        return false; // the app pops this screen, which destroys the player
    }
  }

  private start(source: EpisodeSource): void {
    if (this.mode === 'mse') {
      this.player = new HlsPlayer(this.video, this.ctx.net);
      this.player.onError = (message) => this.showError(message);
      void this.player.load(source.url).then(() => this.autoplay());
    } else {
      // Native playback does not need CORS, so no proxy.
      this.video.src = source.url;
      this.autoplay();
    }
    this.refreshTimer = setInterval(() => {
      this.updateProgress();
      if (!this.statsPanel.hidden) this.renderStats();
    }, 500);
  }

  private autoplay(): void {
    this.video.play().catch(() => this.updateState());
  }

  private togglePlay(): void {
    if (this.video.paused) void this.video.play();
    else this.video.pause();
  }

  private seekBy(delta: number): void {
    const duration = Number.isFinite(this.video.duration) ? this.video.duration : Infinity;
    this.video.currentTime = Math.min(Math.max(0, this.video.currentTime + delta), duration - 0.5);
  }

  private showOverlay(): void {
    this.overlay.classList.add('visible');
    if (this.hideTimer) clearTimeout(this.hideTimer);
    this.hideTimer = setTimeout(() => {
      if (!this.video.paused) this.overlay.classList.remove('visible');
    }, OVERLAY_TIMEOUT);
  }

  private updateState(): void {
    const { t } = this.ctx;
    this.state.textContent = this.video.paused ? t.paused : t.playing;
    this.element.classList.toggle('paused', this.video.paused);
    if (this.video.paused) this.showOverlay();
  }

  private updateProgress(): void {
    const { currentTime, duration } = this.video;
    if (!Number.isFinite(duration) || duration <= 0) return;
    this.played.style.width = `${(currentTime / duration) * 100}%`;
    const ranges = this.video.buffered;
    let end = currentTime;
    for (let i = 0; i < ranges.length; i++) {
      if (ranges.start(i) <= currentTime + 0.5 && ranges.end(i) > end) end = ranges.end(i);
    }
    this.buffered.style.width = `${(end / duration) * 100}%`;
    this.time.textContent = `${formatClock(currentTime)} / ${formatClock(duration)}`;
    const bar = this.played.parentElement;
    bar?.setAttribute('aria-valuemax', String(Math.round(duration)));
    bar?.setAttribute('aria-valuenow', String(Math.round(currentTime)));
    bar?.setAttribute('aria-valuetext', this.time.textContent);
  }

  private renderStats(): void {
    const { locale } = this.ctx;
    const stats: PlayerStats | null = this.player?.stats() ?? null;
    const rows: Array<[string, string]> = [['Mode', MODE_LABELS[this.mode]]];
    if (stats) {
      const r = stats.rendition;
      rows.push(
        [
          'Segments',
          stats.format === 'fmp4'
            ? 'fMP4 (passthrough)'
            : stats.format
              ? `${stats.format.toUpperCase()} → fMP4 (transmuxed)`
              : '–',
        ],
        [
          'Rendition',
          r
            ? `${r.width && r.height ? `${r.width}×${r.height}` : '–'} · ${formatBitrate(r.bandwidth, locale)} (${r.index + 1}/${r.count})`
            : '–',
        ],
        ['Codecs', r?.codecs || '–'],
        [
          'Buffer ahead',
          Object.entries(stats.bufferAhead)
            .map(([kind, seconds]) => `${kind} ${(seconds ?? 0).toFixed(1)} s`)
            .join(' · ') || '–',
        ],
        ['Throughput', formatBitrate(stats.throughput, locale)],
        [
          'ABR',
          `${stats.abrReason} · ${formatCount(stats.switches, locale)} ${stats.switches === 1 ? 'switch' : 'switches'}`,
        ],
      );
    }
    const quality = this.video.getVideoPlaybackQuality?.();
    if (quality) {
      rows.push([
        'Dropped frames',
        `${formatCount(quality.droppedVideoFrames, locale)} / ${formatCount(quality.totalVideoFrames, locale)}`,
      ]);
    }
    this.statsPanel.replaceChildren(
      ...rows.flatMap(([term, value]) => [el('dt', { text: term }), el('dd', { text: value })]),
    );
  }

  private showError(message: string): void {
    const { t } = this.ctx;
    this.errorPanel.replaceChildren(
      el('h2', { text: t.errorTitle }),
      el('p', { text: message }),
      el('p', { class: 'hint', text: t.errorBack }),
    );
    this.errorPanel.hidden = false;
    this.ctx.app.announce(`${t.errorTitle}. ${message}`);
  }
}
