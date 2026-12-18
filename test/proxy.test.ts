import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  isBlockedAddress,
  parseTarget,
  type Resolve,
  type TargetResult,
} from '../server/proxy-core.ts';
import { createProxyHandler, type ProxyOptions } from '../server/proxy.ts';

const BODY = Buffer.from('0123456789abcdefghij'); // 20 bytes

type Route = (req: IncomingMessage, res: ServerResponse) => void;

const routes: Record<string, Route> = {
  '/file': (req, res) => {
    const range = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? '');
    if (range) {
      const start = Number(range[1]);
      const end = Number(range[2]);
      res.writeHead(206, {
        'content-type': 'video/mp2t',
        'content-length': String(end - start + 1),
        'content-range': `bytes ${start}-${end}/${BODY.length}`,
        'accept-ranges': 'bytes',
      });
      res.end(BODY.subarray(start, end + 1));
      return;
    }
    res.writeHead(200, {
      'content-type': 'video/mp2t',
      'content-length': String(BODY.length),
      'accept-ranges': 'bytes',
      'set-cookie': 'tracking=1',
    });
    res.end(req.method === 'HEAD' ? undefined : BODY);
  },
  '/echo-headers': (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(req.headers));
  },
  '/missing': (_req, res) => {
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not here');
  },
  '/redirect': (_req, res) => {
    res.writeHead(302, { location: '/file' });
    res.end();
  },
  '/redirect-private': (_req, res) => {
    res.writeHead(302, { location: 'http://blocked.invalid/secret' });
    res.end();
  },
  '/redirect-to-private-name': (_req, res) => {
    res.writeHead(302, { location: `http://loopback.test:${upstreamPort()}/file` });
    res.end();
  },
  '/gzip': (_req, res) => {
    const gzipped = gzipSync(BODY);
    res.writeHead(200, {
      'content-type': 'application/rss+xml',
      'content-encoding': 'gzip',
      'content-length': String(gzipped.length),
    });
    res.end(gzipped);
  },
  '/redirect-loop': (_req, res) => {
    res.writeHead(302, { location: '/redirect-loop' });
    res.end();
  },
  '/hang': () => {
    // Never responds.
  },
};

function listen(server: Server): Promise<string> {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    });
  });
}

function close(server: Server): Promise<void> {
  server.closeAllConnections();
  return new Promise((resolve) => server.close(() => resolve()));
}

// The real validator refuses 127.0.0.1, where the test upstream runs.
// This one allows it, but still refuses the host used for the redirect test.
function testValidator(raw: string | null): TargetResult {
  const result = parseTarget(raw);
  if (!result.ok && result.status === 403) return { ok: true, url: new URL(raw ?? '') };
  if (result.ok && result.url.hostname === 'blocked.invalid') {
    return { ok: false, status: 403, reason: 'blocked' };
  }
  return result;
}

// Names for the DNS tests. The test upstream runs on 127.0.0.1, so
// testIsBlocked treats that one address as public; the others stay blocked.
const names: Record<string, string[]> = {
  'public.test': ['127.0.0.1'],
  'loopback.test': ['127.0.0.2'],
  'lan.test': ['192.168.1.1'],
  'v6-loopback.test': ['::1'],
  'mapped.test': ['::ffff:127.0.0.2'],
  'mixed.test': ['127.0.0.1', '10.0.0.5'],
};

const fakeResolve: Resolve = (hostname) => {
  const addresses = names[hostname];
  if (!addresses) return Promise.reject(Object.assign(new Error(hostname), { code: 'ENOTFOUND' }));
  return Promise.resolve(
    addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })),
  );
};

function testIsBlocked(ip: string): boolean {
  return ip !== '127.0.0.1' && isBlockedAddress(ip);
}

let upstream: Server;
let proxy: Server;
let upstreamUrl: string;
let proxyUrl: string;

async function startProxy(options: ProxyOptions): Promise<void> {
  proxy = createServer(createProxyHandler(options));
  proxyUrl = await listen(proxy);
}

function viaProxy(path: string): string {
  return `${proxyUrl}/proxy?url=${encodeURIComponent(upstreamUrl + path)}`;
}

function upstreamPort(): string {
  return new URL(upstreamUrl).port;
}

function viaProxyAt(hostname: string, path: string): string {
  const target = `http://${hostname}:${upstreamPort()}${path}`;
  return `${proxyUrl}/proxy?url=${encodeURIComponent(target)}`;
}

beforeEach(async () => {
  upstream = createServer((req, res) => {
    const route = routes[new URL(req.url ?? '/', 'http://x').pathname];
    if (route) route(req, res);
    else res.writeHead(500).end();
  });
  upstreamUrl = await listen(upstream);
  await startProxy({ validate: testValidator, timeoutMs: 200 });
});

afterEach(async () => {
  await Promise.all([close(upstream), close(proxy)]);
});

describe('proxy handler', () => {
  it('passes a GET through with media headers and CORS, but not cookies', async () => {
    const res = await fetch(viaProxy('/file'));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('video/mp2t');
    expect(res.headers.get('content-length')).toBe('20');
    expect(res.headers.get('accept-ranges')).toBe('bytes');
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(await res.text()).toBe(BODY.toString());
  });

  it('passes a Range request through as 206 with Content-Range', async () => {
    const res = await fetch(viaProxy('/file'), { headers: { range: 'bytes=5-9' } });
    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe('bytes 5-9/20');
    expect(await res.text()).toBe('56789');
  });

  it('answers HEAD without a body', async () => {
    const res = await fetch(viaProxy('/file'), { method: 'HEAD' });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-length')).toBe('20');
    expect(await res.text()).toBe('');
  });

  it('sends only Range and accept-encoding upstream', async () => {
    const res = await fetch(viaProxy('/echo-headers'), {
      headers: { range: 'bytes=0-1', cookie: 'secret=1', authorization: 'Bearer x' },
    });
    const sent = (await res.json()) as Record<string, string>;
    expect(sent.range).toBe('bytes=0-1');
    expect(sent['accept-encoding']).toBe('identity');
    expect(sent.cookie).toBeUndefined();
    expect(sent.authorization).toBeUndefined();
  });

  it('passes upstream error statuses through', async () => {
    const res = await fetch(viaProxy('/missing'));
    expect(res.status).toBe(404);
  });

  it('follows redirects', async () => {
    const res = await fetch(viaProxy('/redirect'));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(BODY.toString());
  });

  it('refuses a redirect to a blocked address with 403', async () => {
    const res = await fetch(viaProxy('/redirect-private'));
    expect(res.status).toBe(403);
  });

  it('gives up on redirect loops with 502', async () => {
    const res = await fetch(viaProxy('/redirect-loop'));
    expect(res.status).toBe(502);
  });

  it('returns 504 when upstream does not respond in time', async () => {
    const res = await fetch(viaProxy('/hang'));
    expect(res.status).toBe(504);
  });

  it('returns 502 when upstream cannot be reached', async () => {
    const deadUrl = upstreamUrl;
    await close(upstream);
    upstream = createServer();
    upstreamUrl = await listen(upstream);
    const res = await fetch(`${proxyUrl}/proxy?url=${encodeURIComponent(deadUrl + '/file')}`);
    expect(res.status).toBe(502);
  });

  it('rejects a bad url with 400 and a private address with 403 by default', async () => {
    await close(proxy);
    await startProxy({});
    const bad = await fetch(`${proxyUrl}/proxy?url=${encodeURIComponent('ftp://example.com')}`);
    expect(bad.status).toBe(400);
    const priv = await fetch(viaProxy('/file'));
    expect(priv.status).toBe(403);
  });

  it('rejects methods other than GET, HEAD and OPTIONS with 405', async () => {
    const res = await fetch(viaProxy('/file'), { method: 'POST', body: 'x' });
    expect(res.status).toBe(405);
  });

  it('sends no CORS headers when cors is off', async () => {
    await close(proxy);
    await startProxy({ validate: testValidator, cors: false });
    const ok = await fetch(viaProxy('/file'));
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe(BODY.toString());
    const refused = await fetch(viaProxy('/redirect-private'));
    expect(refused.status).toBe(403);
    const preflight = await fetch(viaProxy('/file'), { method: 'OPTIONS' });
    for (const res of [ok, refused, preflight]) {
      expect(res.headers.get('access-control-allow-origin')).toBeNull();
    }
    expect(preflight.headers.get('access-control-allow-headers')).toBeNull();
  });

  it('passes a compressed body through with its encoding and length', async () => {
    const res = await fetch(viaProxy('/gzip'));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-encoding')).toBe('gzip');
    expect(res.headers.get('content-length')).toBe(String(gzipSync(BODY).length));
    expect(await res.text()).toBe(BODY.toString()); // fetch() decodes it
  });

  it('answers a CORS preflight allowing Range', async () => {
    const res = await fetch(viaProxy('/file'), { method: 'OPTIONS' });
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(res.headers.get('access-control-allow-headers')?.toLowerCase()).toContain('range');
  });
});

describe('proxy handler with DNS names', () => {
  beforeEach(async () => {
    await close(proxy);
    await startProxy({ resolve: fakeResolve, isBlockedAddress: testIsBlocked, timeoutMs: 200 });
  });

  it('fetches through a name that resolves to a public address', async () => {
    const res = await fetch(viaProxyAt('public.test', '/file'));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(BODY.toString());
  });

  it.each(['loopback.test', 'lan.test', 'v6-loopback.test', 'mapped.test', 'mixed.test'])(
    'refuses %s, which resolves to a private address, with 403',
    async (hostname) => {
      const res = await fetch(viaProxyAt(hostname, '/file'));
      expect(res.status).toBe(403);
    },
  );

  it('refuses a redirect to a name that resolves to a private address with 403', async () => {
    const res = await fetch(viaProxyAt('public.test', '/redirect-to-private-name'));
    expect(res.status).toBe(403);
  });

  it('returns 502 when a name does not resolve', async () => {
    const res = await fetch(viaProxyAt('missing.test', '/file'));
    expect(res.status).toBe(502);
  });

  it('checks resolved addresses with the default check when none is given', async () => {
    await close(proxy);
    await startProxy({ resolve: fakeResolve });
    const res = await fetch(viaProxyAt('public.test', '/file')); // 127.0.0.1
    expect(res.status).toBe(403);
  });
});
