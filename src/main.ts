import './legacy-shims.ts';
import './styles.css';
import { Net } from './net/net.ts';
import { App } from './ui/app.ts';
import { pickLocale, strings } from './ui/i18n.ts';
import { HomeScreen } from './ui/screens/home.ts';
import { registerRemoteKeys, type TizenGlobal } from './ui/tizen.ts';

const root = document.querySelector<HTMLElement>('#app');
if (root) {
  const locale = pickLocale(location.search, navigator.languages ?? [navigator.language]);
  document.documentElement.lang = locale;

  // The dev server mounts the proxy at /proxy. A static build has none,
  // unless VITE_PROXY_BASE points at one.
  const proxyBase = import.meta.env.DEV ? '/proxy' : (import.meta.env.VITE_PROXY_BASE ?? null);

  // Inside a Samsung TV app, ask for the remote's media, Info and color keys.
  registerRemoteKeys((globalThis as { tizen?: TizenGlobal }).tizen);

  const app = new App(root);
  const home = new HomeScreen({ net: new Net({ proxyBase }), locale, t: strings(locale), app });
  app.push(home);

  // ?feed=<url> opens a feed straight away (handy for links and tests).
  const feed = new URLSearchParams(location.search).get('feed');
  if (feed) void home.open(feed);
}
