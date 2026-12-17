// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Net } from '../../src/net/net.ts';
import { App } from '../../src/ui/app.ts';
import { FEATURED_FEEDS } from '../../src/ui/featured.ts';
import { strings } from '../../src/ui/i18n.ts';
import { HomeScreen } from '../../src/ui/screens/home.ts';

const KEY = 'blue-line:recent-feeds';

function setUp(recent: { url: string; title: string; artworkUrl: string | null }[] = []) {
  document.body.replaceChildren();
  // jsdom does no layout, so it has no scrollIntoView.
  Element.prototype.scrollIntoView = () => {};
  // Node's own localStorage global shadows jsdom's; give each test its own.
  const store = new Map<string, string>([[KEY, JSON.stringify(recent)]]);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
  });
  const root = document.createElement('main');
  document.body.append(root);
  const app = new App(root);
  const net = new Net({ proxyBase: null, fetch: vi.fn() });
  app.push(new HomeScreen({ net, locale: 'en', t: strings('en'), app }));
  return [...document.querySelectorAll('.card-title')].map((node) => node.textContent);
}

describe('built-in feeds', () => {
  beforeEach(() => vi.unstubAllGlobals());

  it('follow the demo card on the home screen', () => {
    expect(setUp()).toEqual(['Blue Line demo', ...FEATURED_FEEDS.map((feed) => feed.title)]);
  });

  it('come before recent feeds, and are not shown twice', () => {
    const appStories = FEATURED_FEEDS[0]!;
    const titles = setUp([
      { url: 'https://example.com/feed.xml', title: 'Recent show', artworkUrl: null },
      { url: appStories.url, title: appStories.title, artworkUrl: null },
    ]);
    expect(titles).toEqual([
      'Blue Line demo',
      ...FEATURED_FEEDS.map((feed) => feed.title),
      'Recent show',
    ]);
  });
});
