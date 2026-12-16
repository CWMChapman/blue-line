import legacy from '@vitejs/plugin-legacy';
import { defineConfig } from 'vitest/config';
import { createProxyHandler } from './server/proxy.ts';

export default defineConfig({
  plugins: [
    // A second, Babel-transpiled bundle with core-js polyfills, loaded only by
    // browsers without ES module support: old TV engines.
    legacy({ targets: ['chrome >= 53'] }),
    {
      // Serves /proxy?url=... from the dev server, so dev needs one process.
      name: 'blue-line-proxy',
      configureServer(server) {
        const handleProxy = createProxyHandler();
        server.middlewares.use('/proxy', (req, res) => {
          void handleProxy(req, res);
        });
      },
    },
  ],
  test: {
    include: ['test/**/*.test.ts'],
  },
});
