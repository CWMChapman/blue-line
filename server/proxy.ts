import { lookup as dnsLookup } from 'node:dns/promises';
import {
  request as httpRequest,
  type IncomingMessage,
  type RequestOptions,
  type ServerResponse,
} from 'node:http';
import { request as httpsRequest } from 'node:https';
import { pipeline } from 'node:stream/promises';
import {
  BlockedAddressError,
  createCheckedLookup,
  isBlockedAddress,
  parseTarget,
  pickRequestHeaders,
  pickResponseHeaders,
  type Resolve,
  type TargetResult,
} from './proxy-core.ts';

export interface ProxyOptions {
  /** How long to wait for upstream response headers. The body may take longer. */
  timeoutMs?: number;
  /** Validates each URL, including every redirect hop. */
  validate?: (raw: string | null) => TargetResult;
  /**
   * Whether to send CORS headers (default true), which an app on another origin
   * needs. Off, a page on another site can no longer read what the proxy fetched.
   */
  cors?: boolean;
  /** Resolves host names (default: dns.lookup). Tests replace it to avoid real DNS. */
  resolve?: Resolve;
  /** Decides which resolved addresses are refused (default: local and private ones). */
  isBlockedAddress?: (ip: string) => boolean;
}

const MAX_REDIRECTS = 5;

const systemResolve: Resolve = (hostname, options) =>
  dnsLookup(hostname, { ...options, all: true });

class ProxyError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function sendError(res: ServerResponse, status: number, message: string, cors: boolean): void {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  res.writeHead(status, {
    'content-type': 'text/plain; charset=utf-8',
    ...(cors ? { 'access-control-allow-origin': '*' } : {}),
  });
  res.end(message);
}

/** Sends one request and resolves with the response once its headers arrive. */
function send(url: URL, options: RequestOptions): Promise<IncomingMessage> {
  const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    request(url, options, resolve).on('error', reject).end();
  });
}

/**
 * Handles `?url=<target>` requests by fetching the target and streaming it back.
 * Redirects are followed by hand so every hop goes through `validate`, and every
 * host name is resolved through a lookup that refuses local and private addresses.
 */
export function createProxyHandler(options: ProxyOptions = {}) {
  const timeoutMs = options.timeoutMs ?? 15_000;
  const validate = options.validate ?? parseTarget;
  const cors = options.cors ?? true;
  const lookup = createCheckedLookup(
    options.resolve ?? systemResolve,
    options.isBlockedAddress ?? isBlockedAddress,
  );

  return async function handleProxy(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? 'GET';

    if (method === 'OPTIONS') {
      const preflight = {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET, HEAD, OPTIONS',
        'access-control-allow-headers': 'Range',
        'access-control-max-age': '86400',
      };
      res.writeHead(204, cors ? preflight : {});
      res.end();
      return;
    }
    if (method !== 'GET' && method !== 'HEAD') {
      sendError(res, 405, 'Method not allowed', cors);
      return;
    }

    // Cancels the upstream request on timeout or when the browser goes away
    // (for example when the player aborts a segment request after a seek).
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(new ProxyError(504, 'Upstream timed out')),
      timeoutMs,
    );
    res.on('close', () => {
      if (!res.writableFinished) controller.abort();
    });

    try {
      const raw = new URL(req.url ?? '/', 'http://proxy.local').searchParams.get('url');
      let target = validate(raw);
      let upstream: IncomingMessage | undefined;

      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        if (!target.ok) throw new ProxyError(target.status, target.reason);

        upstream = await send(target.url, {
          method,
          headers: pickRequestHeaders(req.headers),
          lookup,
          signal: controller.signal,
        });

        const status = upstream.statusCode ?? 502;
        const location = upstream.headers.location;
        if (status < 300 || status >= 400 || !location) break;

        upstream.destroy();
        upstream = undefined;
        target = validate(new URL(location, target.url).href);
      }
      clearTimeout(timer);

      if (!upstream) throw new ProxyError(502, 'Too many redirects');

      res.writeHead(upstream.statusCode ?? 502, pickResponseHeaders(upstream.headers, cors));
      if (method === 'HEAD') {
        upstream.destroy();
        res.end();
        return;
      }
      await pipeline(upstream, res);
    } catch (error) {
      clearTimeout(timer);
      if (res.destroyed) return; // The browser went away; nothing to report.
      const reason: unknown = controller.signal.aborted ? controller.signal.reason : error;
      if (reason instanceof ProxyError) sendError(res, reason.status, reason.message, cors);
      else if (reason instanceof BlockedAddressError) sendError(res, 403, reason.message, cors);
      else sendError(res, 502, 'Upstream request failed', cors);
    }
  };
}
