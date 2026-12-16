import { defineConfig } from '@playwright/test';

// End-to-end checks in real Chrome (Playwright's bundled Chromium lacks the
// H.264/AAC decoders). They stream Apple's public test streams, so they
// need a network connection.
export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  workers: 1,
  use: {
    baseURL: 'http://localhost:5180',
    channel: 'chrome',
    viewport: { width: 1920, height: 1080 },
    launchOptions: { args: ['--autoplay-policy=no-user-gesture-required'] },
  },
  webServer: {
    command: 'npx vite --port 5180 --strictPort',
    url: 'http://localhost:5180',
    reuseExistingServer: true,
  },
});
