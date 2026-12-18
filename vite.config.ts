import legacy from '@vitejs/plugin-legacy';
import { defineConfig } from 'vitest/config';
import { createProxyHandler } from './server/proxy.ts';

export default defineConfig({
  plugins: [
    // A second, Babel-transpiled bundle with core-js polyfills, loaded by engines
    // that fail Vite's modern-browser check (it needs import.meta.resolve, Chrome
    // 105). That includes Chromium 76 on 2021 Samsung TVs, which has ES modules
    // but not the ES2020 syntax (?? and ?.) in the modern bundle.
    legacy({ targets: ['chrome >= 53'] }),
    {
      // Serves /proxy?url=... from the dev server, so dev needs one process.
      name: 'blue-line-proxy',
      configureServer(server) {
        // The app calls /proxy from the same origin, so no CORS headers: other
        // sites open in the browser must not be able to read through the proxy.
        const handleProxy = createProxyHandler({ cors: false });
        server.middlewares.use('/proxy', (req, res) => {
          void handleProxy(req, res);
        });
      },
    },
  ],
  server: {
    // Loopback only by default: the proxy fetches whatever URL it is given.
    // `npm run dev:lan` listens on the LAN too, for testing from a TV.
    // Vite refuses unknown hostnames (DNS-rebinding protection); allow the
    // Bonjour names of machines on the LAN (name.local).
    allowedHosts: ['.local'],
  },
  test: {
    include: ['test/**/*.test.ts'],
  },
});
