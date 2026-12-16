import { htmlToText } from '../../feed/parse.ts';
import type { Episode, Feed, SourceKind } from '../../feed/types.ts';
import type { Context, Screen } from '../app.ts';
import { artwork, el } from '../dom.ts';
import { FocusList } from '../focus-list.ts';
import { formatCount, formatDate, formatDuration } from '../format.ts';
import type { Strings } from '../i18n.ts';
import type { Action } from '../keys.ts';
import { PlayerScreen } from './player.ts';

/** Rows are rendered in pages, so a 1,600-episode feed opens instantly. */
const PAGE = 40;

export function kindLabel(kind: SourceKind | undefined, t: Strings): string {
  switch (kind) {
    case 'hls':
      return t.kindHls;
    case 'video':
      return t.kindVideo;
    case 'audio':
      return t.kindAudio;
    default:
      return t.kindUnsupported;
  }
}

export class EpisodesScreen implements Screen {
  readonly element: HTMLElement;
  private readonly ctx: Context;
  private readonly feed: Feed;
  private readonly list: HTMLElement;
  private readonly detail: HTMLElement;
  private readonly focus = new FocusList();
  private rendered = 0;

  constructor(ctx: Context, feed: Feed) {
    this.ctx = ctx;
    this.feed = feed;
    const { t, locale } = ctx;

    this.list = el('ol', {
      class: 'episode-list',
      attrs: { 'aria-label': feed.title || t.untitled },
    });
    this.detail = el('p', { class: 'episode-detail' });
    this.focus.onChange = (index) => this.onFocus(index);

    this.element = el(
      'section',
      { class: 'screen episodes', attrs: { 'aria-label': feed.title } },
      [
        el('aside', { class: 'show' }, [
          artwork(feed.artworkUrl, 'show-art'),
          el('h1', { class: 'show-title', text: feed.title || t.untitled }),
          el('p', {
            class: 'show-count',
            text: t.episodes(feed.episodes.length, formatCount(feed.episodes.length, locale)),
          }),
          el('div', { class: 'blue-line short', attrs: { 'aria-hidden': 'true' } }),
          this.detail,
        ]),
        this.list,
      ],
    );
    this.renderMore();
    this.focus.set(this.focus.items, 0);
  }

  show(): void {
    this.focus.focus();
  }

  handle(action: Action): boolean {
    if (action === 'ok') {
      this.play(this.focus.index);
      return true;
    }
    if (action === 'back') return false;
    return this.focus.move(action);
  }

  private renderMore(): void {
    const episodes = this.feed.episodes.slice(this.rendered, this.rendered + PAGE);
    const rows = episodes.map((episode, i) => this.row(episode, this.rendered + i));
    this.list.append(...rows.map((row) => el('li', {}, [row])));
    this.rendered += episodes.length;
    this.focus.extend(rows);
  }

  private row(episode: Episode, index: number): HTMLElement {
    const { t, locale } = this.ctx;
    const kind = episode.best?.kind;
    const meta = [
      formatDate(episode.published, locale),
      formatDuration(episode.durationSeconds, locale),
    ]
      .filter(Boolean)
      .join(' · ');
    const button = el('button', { class: 'episode', attrs: { type: 'button' } }, [
      el('span', { class: 'episode-title', text: episode.title || t.untitled }),
      el('span', { class: 'episode-meta' }, [
        el('span', { text: meta }),
        el('span', { class: `badge badge-${kind ?? 'none'}`, text: kindLabel(kind, t) }),
      ]),
    ]);
    if (!episode.best) button.setAttribute('aria-disabled', 'true');
    button.addEventListener('click', () => this.play(index));
    return button;
  }

  private onFocus(index: number): void {
    if (index > this.rendered - 10 && this.rendered < this.feed.episodes.length) this.renderMore();
    const episode = this.feed.episodes[index];
    if (!episode) return;
    const { t, locale } = this.ctx;
    // Converting the description is deferred to here: only the focused one.
    this.detail.textContent = htmlToText(episode.descriptionHtml);
    const position = t.episodeOf(
      formatCount(index + 1, locale),
      formatCount(this.feed.episodes.length, locale),
    );
    const kind = kindLabel(episode.best?.kind, t);
    this.ctx.app.announce(`${episode.title}. ${kind}. ${position}.`);
  }

  private play(index: number): void {
    const episode = this.feed.episodes[index];
    if (!episode) return;
    if (!episode.best) {
      this.ctx.app.announce(this.ctx.t.nothingPlayable);
      return;
    }
    this.ctx.app.push(new PlayerScreen(this.ctx, this.feed, episode, episode.best));
  }
}
