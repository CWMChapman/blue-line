/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Proxy for feeds whose hosts refuse cross-origin reads, in a production build. */
  readonly VITE_PROXY_BASE?: string;
}
