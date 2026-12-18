import type { LookupAddress, LookupOptions } from 'node:dns';
import type { IncomingHttpHeaders } from 'node:http';
import { BlockList, isIP, type LookupFunction } from 'node:net';

export type TargetResult =
  { ok: true; url: URL } | { ok: false; status: 400 | 403; reason: string };

// Loopback, private, link-local and other non-public ranges.
const blocked = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.168.0.0', 16],
  ['198.18.0.0', 15], // benchmarking
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, and broadcast
] as const) {
  blocked.addSubnet(net, prefix, 'ipv4');
}
blocked.addAddress('::', 'ipv6');
blocked.addAddress('::1', 'ipv6');
blocked.addSubnet('fc00::', 7, 'ipv6'); // unique local
blocked.addSubnet('fe80::', 10, 'ipv6'); // link-local
blocked.addSubnet('fec0::', 10, 'ipv6'); // site-local (deprecated)
blocked.addSubnet('ff00::', 8, 'ipv6'); // multicast
// These carry an IPv4 address inside them, which could be a private one.
blocked.addSubnet('64:ff9b::', 96, 'ipv6'); // NAT64
blocked.addSubnet('2002::', 16, 'ipv6'); // 6to4

/**
 * The IPv4 address inside an IPv4-mapped IPv6 address, in either form:
 * `::ffff:7f00:1` (how URL normalises it) or `::ffff:127.0.0.1` (how dns.lookup reports it).
 */
function unmapIPv4(ipv6: string): string | null {
  const dotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ipv6);
  if (dotted) return dotted[1] ?? null;
  const match = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(ipv6);
  if (!match) return null;
  const hi = parseInt(match[1] ?? '', 16);
  const lo = parseInt(match[2] ?? '', 16);
  return [hi >> 8, hi & 0xff, lo >> 8, lo & 0xff].join('.');
}

/** Whether an IP address is loopback, private or otherwise not public. */
export function isBlockedAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return blocked.check(ip, 'ipv4');
  if (family === 6) {
    const mapped = unmapIPv4(ip);
    return mapped ? blocked.check(mapped, 'ipv4') : blocked.check(ip, 'ipv6');
  }
  return false;
}

function isBlockedHost(hostname: string): boolean {
  // `localhost.` is the same host as `localhost`: a trailing dot only marks the name as absolute.
  const host = hostname.toLowerCase().replace(/\.+$/, '');
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  // A DNS name passes here; the addresses it resolves to are checked when connecting.
  return isBlockedAddress(host.startsWith('[') ? host.slice(1, -1) : host);
}

/** Raised when a name resolves to a blocked address, so the proxy can answer 403. */
export class BlockedAddressError extends Error {
  readonly code = 'EBLOCKEDADDRESS';
}

/** Resolves a name to all its addresses, as `dns.promises.lookup` with `all: true` does. */
export type Resolve = (hostname: string, options: LookupOptions) => Promise<LookupAddress[]>;

/**
 * A `lookup` for `http.request` that refuses a name if any of its addresses is
 * blocked. The socket connects to the addresses checked here, not to a second
 * resolution, so a name cannot pass the check and then resolve somewhere else.
 */
export function createCheckedLookup(
  resolve: Resolve,
  isBlocked: (ip: string) => boolean = isBlockedAddress,
): LookupFunction {
  return (hostname, options, callback) => {
    resolve(hostname, { family: options.family, hints: options.hints }).then(
      (addresses) => {
        const first = addresses[0];
        if (!first) {
          callback(
            Object.assign(new Error(`No address for ${hostname}`), { code: 'ENOTFOUND' }),
            '',
          );
        } else if (addresses.some(({ address }) => isBlocked(address))) {
          callback(
            new BlockedAddressError(`${hostname} resolves to a local or private address`),
            '',
          );
        } else if (options.all) {
          // Node asks for every address when it tries IPv4 and IPv6 in turn (autoSelectFamily).
          callback(null, addresses);
        } else {
          callback(null, first.address, first.family);
        }
      },
      (error: NodeJS.ErrnoException) => callback(error, ''),
    );
  };
}

/** Validates the `url` query parameter of a proxy request. */
export function parseTarget(raw: string | null): TargetResult {
  if (!raw) return { ok: false, status: 400, reason: 'Missing url parameter' };

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, status: 400, reason: 'Malformed url' };
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, status: 400, reason: 'Only http and https URLs are allowed' };
  }
  if (url.username || url.password) {
    return { ok: false, status: 400, reason: 'URLs with credentials are not allowed' };
  }
  if (isBlockedHost(url.hostname)) {
    return { ok: false, status: 403, reason: 'Local and private addresses are not allowed' };
  }
  return { ok: true, url };
}

/**
 * Headers sent upstream: only Range, plus a request for an uncompressed body.
 * With Range, fetch() already adds `Accept-Encoding: identity` (Fetch spec),
 * so we only add it ourselves when there is no Range.
 */
export function pickRequestHeaders(incoming: IncomingHttpHeaders): Record<string, string> {
  if (typeof incoming.range === 'string') return { range: incoming.range };
  return { 'accept-encoding': 'identity' };
}

const FORWARDED_RESPONSE_HEADERS = [
  'content-type',
  'content-length',
  'content-range',
  'accept-ranges',
] as const;

/** Headers sent back to the browser: the ones a media player needs, plus CORS unless it is off. */
export function pickResponseHeaders(upstream: Headers, cors = true): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const name of FORWARDED_RESPONSE_HEADERS) {
    const value = upstream.get(name);
    if (value !== null) headers[name] = value;
  }

  // fetch() decompresses the body, so the upstream length would be wrong.
  const encoding = upstream.get('content-encoding');
  if (encoding && encoding !== 'identity') delete headers['content-length'];

  if (cors) {
    headers['access-control-allow-origin'] = '*';
    headers['access-control-expose-headers'] = 'Content-Length, Content-Range, Accept-Ranges';
  }
  return headers;
}
