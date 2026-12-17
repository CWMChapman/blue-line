import demoFeedXml from '../../demo-feed.xml?raw';
import { loadFeed } from '../../feed/load.ts';
import { parseFeed } from '../../feed/parse.ts';
import type { Feed } from '../../feed/types.ts';
import type { Context, Screen } from '../app.ts';
import { artwork, el } from '../dom.ts';
import { FocusList } from '../focus-list.ts';
import type { Action } from '../keys.ts';
import { loadRecent, saveRecent } from '../recent.ts';
import { EpisodesScreen } from './episodes.ts';

export const DEMO_FEED_PATH = 'demo/feed.xml';
const CARD_COLUMNS = 3;

/** The demo feed's address, wherever the app is hosted. Its artwork is next to it. */
export function demoFeedUrl(): string {
  return new URL(`${import.meta.env.BASE_URL}${DEMO_FEED_PATH}`, location.href).href;
}

/**
 * The demo feed is part of the bundle, so it opens without a request. A
 * packaged TV app is loaded from the file system, where there is no http
 * address to fetch it from.
 */
export function loadDemoFeed(): Feed {
  return parseFeed(demoFeedXml, demoFeedUrl());
}

export class HomeScreen implements Screen {
  readonly element: HTMLElement;
  private readonly ctx: Context;
  private readonly input: HTMLInputElement;
  private readonly button: HTMLButtonElement;
  private readonly status: HTMLElement;
  private readonly cards: HTMLElement;
  /** Two focus zones: the form (input, button) and a grid of feed cards. */
  private readonly form = new FocusList(2);
  private readonly grid = new FocusList(CARD_COLUMNS);
  private zone: FocusList = this.form;
  private loading: AbortController | null = null;

  constructor(ctx: Context) {
    this.ctx = ctx;
    const { t } = ctx;

    this.input = el('input', {
      class: 'feed-input',
      attrs: {
        id: 'feed-url',
        type: 'url',
        inputmode: 'url',
        autocomplete: 'off',
        spellcheck: 'false',
        placeholder: t.feedPlaceholder,
      },
    });
    this.button = el('button', { class: 'button', text: t.open, attrs: { type: 'submit' } });
    this.status = el('p', { class: 'status', attrs: { role: 'status' } });
    this.cards = el('div', { class: 'cards' });

    const form = el('form', { class: 'feed-form', attrs: { novalidate: '' } }, [
      el('label', { class: 'label', text: t.feedLabel, attrs: { for: 'feed-url' } }),
      el('div', { class: 'feed-row' }, [this.input, this.button]),
      this.status,
    ]);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      void this.open(this.input.value);
    });

    this.element = el('section', { class: 'screen home', attrs: { 'aria-label': t.appName } }, [
      el('header', { class: 'brand' }, [
        el('h1', { class: 'brand-name', text: t.appName }),
        el('div', { class: 'blue-line', attrs: { 'aria-hidden': 'true' } }),
        el('p', { class: 'tagline', text: t.tagline }),
      ]),
      form,
      this.cards,
    ]);
  }

  show(): void {
    this.renderCards();
    this.zone.focus();
  }

  handle(action: Action): boolean {
    if (action === 'back') {
      if (!this.loading) return false;
      this.loading.abort();
      return true;
    }
    if (action === 'ok') {
      const current = this.zone.current();
      if (this.zone === this.form) void this.open(this.input.value);
      else current?.click();
      return true;
    }
    if (this.zone.move(action)) return true;
    // Moving off the edge of one zone enters the other.
    if (action === 'down' && this.zone === this.form && this.grid.items.length > 0) {
      this.enter(this.grid, 0);
      return true;
    }
    if (action === 'up' && this.zone === this.grid) {
      this.enter(this.form, 0);
      return true;
    }
    return false;
  }

  private enter(zone: FocusList, index: number): void {
    this.zone = zone;
    zone.focus(index);
  }

  private renderCards(): void {
    const { t } = this.ctx;
    const card = (title: string, subtitle: string, art: string | null, url: string) => {
      const button = el('button', { class: 'card', attrs: { type: 'button' } }, [
        artwork(art, 'card-art'),
        el('span', { class: 'card-text' }, [
          el('span', { class: 'card-title', text: title }),
          el('span', { class: 'card-subtitle', text: subtitle }),
        ]),
      ]);
      button.addEventListener('click', () => void this.open(url));
      return button;
    };

    const demoUrl = demoFeedUrl();
    const recent = loadRecent().filter((item) => item.url !== demoUrl);
    const cards = [
      card(t.demoTitle, t.demoDescription, `${import.meta.env.BASE_URL}demo/art.svg`, demoUrl),
      ...recent.map((item) => card(item.title || item.url, item.url, item.artworkUrl, item.url)),
    ];
    this.cards.replaceChildren(
      el('h2', {
        class: 'section-title',
        text: recent.length ? `${t.tryThese} · ${t.recent}` : t.tryThese,
      }),
      el('div', { class: 'card-grid' }, cards),
    );
    this.form.set([this.input, this.button]);
    this.grid.set(cards);
    // A click or Tab into either zone makes it the active one.
    this.form.onChange = () => (this.zone = this.form);
    this.grid.onChange = () => (this.zone = this.grid);
  }

  async open(url: string): Promise<void> {
    if (!url.trim() || this.loading) return;
    const controller = new AbortController();
    this.loading = controller;
    this.status.textContent = this.ctx.t.loading;
    this.status.classList.remove('error');
    try {
      const feed: Feed =
        url === demoFeedUrl()
          ? loadDemoFeed()
          : await loadFeed(url, this.ctx.net, controller.signal);
      this.status.textContent = '';
      if (feed.url !== demoFeedUrl()) {
        saveRecent({ url: feed.url, title: feed.title, artworkUrl: feed.artworkUrl });
      }
      this.ctx.app.push(new EpisodesScreen(this.ctx, feed));
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        this.status.textContent = '';
      } else {
        this.status.textContent = error instanceof Error ? error.message : String(error);
        this.status.classList.add('error');
        this.ctx.app.announce(this.status.textContent);
      }
    } finally {
      this.loading = null;
    }
  }
}
