export interface NetOptions {
  /** Path of the pass-through proxy (`/proxy` in dev), or null when there is none. */
  proxyBase: string | null;
  fetch?: typeof fetch;
}

export function proxiedUrl(url: string, proxyBase: string): string {
  return `${proxyBase}?url=${encodeURIComponent(url)}`;
}

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

/**
 * Fetches directly when the host allows cross-origin reads, and through the
 * proxy when it does not. A CORS refusal looks like a network error (a
 * TypeError), so the first one for an origin switches that origin to the proxy.
 */
export class Net {
  readonly proxyBase: string | null;
  private readonly fetchImpl: typeof fetch;
  private readonly proxiedOrigins = new Set<string>();

  constructor(options: NetOptions) {
    this.proxyBase = options.proxyBase;
    // Bound, because window.fetch throws when called with another `this`.
    this.fetchImpl = options.fetch ?? fetch.bind(globalThis);
  }

  usesProxyFor(url: string): boolean {
    return this.proxiedOrigins.has(new URL(url).origin);
  }

  async fetch(url: string, init: RequestInit = {}): Promise<Response> {
    const origin = new URL(url).origin;
    if (this.proxyBase && this.proxiedOrigins.has(origin)) {
      return this.fetchImpl(proxiedUrl(url, this.proxyBase), init);
    }
    try {
      return await this.fetchImpl(url, init);
    } catch (error) {
      if (isAbort(error) || !this.proxyBase || !(error instanceof TypeError)) throw error;
      this.proxiedOrigins.add(origin);
      return this.fetchImpl(proxiedUrl(url, this.proxyBase), init);
    }
  }
}
