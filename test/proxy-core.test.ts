import { describe, expect, it } from 'vitest';
import { parseTarget, pickRequestHeaders, pickResponseHeaders } from '../server/proxy-core.ts';

describe('parseTarget', () => {
  it('accepts http and https URLs', () => {
    const http = parseTarget('http://example.com/feed.xml');
    const https = parseTarget('https://example.com/a/b.m3u8?x=1');
    expect(http).toEqual({ ok: true, url: new URL('http://example.com/feed.xml') });
    expect(https.ok && https.url.href).toBe('https://example.com/a/b.m3u8?x=1');
  });

  it('rejects a missing or empty url with 400', () => {
    expect(parseTarget(null)).toMatchObject({ ok: false, status: 400 });
    expect(parseTarget('')).toMatchObject({ ok: false, status: 400 });
  });

  it('rejects malformed URLs with 400', () => {
    expect(parseTarget('not a url')).toMatchObject({ ok: false, status: 400 });
  });

  it.each([
    'ftp://example.com/x',
    'file:///etc/passwd',
    'data:text/plain,hi',
    'javascript:alert(1)',
  ])('rejects non-http scheme %s with 400', (raw) => {
    expect(parseTarget(raw)).toMatchObject({ ok: false, status: 400 });
  });

  it('rejects URLs with credentials', () => {
    expect(parseTarget('https://user:pass@example.com/')).toMatchObject({ ok: false, status: 400 });
  });

  it.each([
    'http://localhost/',
    'http://LOCALHOST:8080/',
    'http://foo.localhost/',
    'http://localhost./', // a trailing dot names the same host
    'http://foo.localhost./',
    'http://127.0.0.1/',
    'http://127.1.2.3/',
    'http://2130706433/', // decimal form of 127.0.0.1
    'http://0.0.0.0/',
    'http://10.0.0.5/',
    'http://172.16.0.1/',
    'http://172.31.255.255/',
    'http://192.168.1.1/',
    'http://169.254.169.254/', // cloud metadata
    'http://100.64.0.1/', // carrier-grade NAT
    'http://192.0.0.8/', // IETF protocol assignments
    'http://198.18.0.1/', // benchmarking
    'http://224.0.0.1/', // multicast
    'http://255.255.255.255/', // reserved and broadcast
    'http://[::1]/',
    'http://[::]/',
    'http://[fd00::1]/',
    'http://[fe80::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://[::ffff:192.168.0.1]/',
    'http://[fec0::1]/', // site-local (deprecated)
    'http://[ff02::1]/', // multicast
    'http://[64:ff9b::7f00:1]/', // NAT64 form of 127.0.0.1
    'http://[2002:7f00:1::]/', // 6to4 form of 127.0.0.1
  ])('refuses local or private address %s with 403', (raw) => {
    expect(parseTarget(raw)).toMatchObject({ ok: false, status: 403 });
  });

  it.each([
    'http://172.15.0.1/',
    'http://172.32.0.1/',
    'http://198.17.0.1/',
    'http://198.20.0.1/',
    'http://8.8.8.8/',
    'http://example.com./',
    'http://[2001:db8::1]/',
  ])('allows public address %s', (raw) => {
    expect(parseTarget(raw).ok).toBe(true);
  });
});

describe('pickRequestHeaders', () => {
  it('forwards only Range (fetch adds accept-encoding itself)', () => {
    expect(
      pickRequestHeaders({ range: 'bytes=0-99', cookie: 'secret=1', 'user-agent': 'x' }),
    ).toEqual({ range: 'bytes=0-99' });
  });

  it('asks for an uncompressed body when there is no Range', () => {
    expect(pickRequestHeaders({})).toEqual({ 'accept-encoding': 'identity' });
  });
});

describe('pickResponseHeaders', () => {
  const cors = {
    'access-control-allow-origin': '*',
    'access-control-expose-headers': 'Content-Length, Content-Range, Accept-Ranges',
  };

  it('forwards only the media headers and adds CORS headers', () => {
    const upstream = new Headers({
      'content-type': 'video/mp2t',
      'content-length': '100',
      'content-range': 'bytes 0-99/1000',
      'accept-ranges': 'bytes',
      'set-cookie': 'a=b',
      'cache-control': 'max-age=60',
    });
    expect(pickResponseHeaders(upstream)).toEqual({
      'content-type': 'video/mp2t',
      'content-length': '100',
      'content-range': 'bytes 0-99/1000',
      'accept-ranges': 'bytes',
      ...cors,
    });
  });

  it('leaves the CORS headers out when asked', () => {
    const upstream = new Headers({ 'content-type': 'video/mp2t' });
    expect(pickResponseHeaders(upstream, false)).toEqual({ 'content-type': 'video/mp2t' });
  });

  it('drops Content-Length when the body was compressed upstream', () => {
    // fetch() decompresses the body, so the upstream length no longer matches.
    const upstream = new Headers({
      'content-type': 'application/rss+xml',
      'content-length': '42',
      'content-encoding': 'gzip',
    });
    expect(pickResponseHeaders(upstream)).toEqual({
      'content-type': 'application/rss+xml',
      ...cors,
    });
  });
});
