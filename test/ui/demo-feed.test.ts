// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { Net } from '../../src/net/net.ts';
import { App } from '../../src/ui/app.ts';
import { strings } from '../../src/ui/i18n.ts';
import { demoFeedUrl, HomeScreen, loadDemoFeed } from '../../src/ui/screens/home.ts';

describe('the demo feed', () => {
  it('is built into the app: three HLS episodes, with artwork next to the feed', () => {
    const feed = loadDemoFeed();
    expect(feed.url).toBe(demoFeedUrl());
    expect(feed.episodes).toHaveLength(3);
    expect(feed.episodes.map((episode) => episode.best?.kind)).toEqual(['hls', 'hls', 'hls']);
    expect(feed.artworkUrl).toBe(new URL('art.svg', demoFeedUrl()).href);
  });

  it('opens without a request, so it also works where the app is not served over http', async () => {
    document.body.replaceChildren();
    // jsdom does no layout, so it has no scrollIntoView.
    Element.prototype.scrollIntoView = () => {};
    const root = document.createElement('main');
    document.body.append(root);
    const fetch = vi.fn().mockRejectedValue(new TypeError('no network'));
    const app = new App(root);
    const home = new HomeScreen({
      net: new Net({ proxyBase: null, fetch }),
      locale: 'en',
      t: strings('en'),
      app,
    });
    app.push(home);

    await home.open(demoFeedUrl());

    expect(fetch).not.toHaveBeenCalled();
    expect(root.textContent).toContain('BipBop: muxed MPEG-TS');
  });
});
