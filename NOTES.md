# Notes

What was built in each milestone, what was hard, and what I learned.

## M0: skeleton and proxy

**Built**

- Vite + TypeScript (strict) + Vitest + ESLint + Prettier. Server code runs in Node directly via type stripping, so there is no build step or extra runner for the proxy.
- `GET /proxy?url=...`: one handler (`server/proxy.ts`), mounted both in the Vite dev server and in a standalone `node:http` server (`npm run proxy`).
  - Passes GET, HEAD and `Range` through and streams the body back, forwarding only `Content-Type`, `Content-Length`, `Content-Range` and `Accept-Ranges`, plus CORS headers.
  - Sends nothing else upstream: no cookies or credentials from the browser.
  - Timeout on time-to-headers only (a long media body is fine); 504 on timeout, 502 on network errors, upstream statuses passed through.
  - Cancels the upstream fetch when the browser disconnects, so aborted segment requests (seeks, quality switches) don't keep downloading.

**Tricky bits**

- `fetch()` follows redirects by itself, which would let a public URL redirect the proxy to `127.0.0.1`. Redirects are followed by hand (`redirect: 'manual'`, at most 5 hops) and every hop is validated. Real feeds need this: an AppStories playlist goes through three tracking redirects.
- `fetch()` decompresses gzip bodies, so the upstream `Content-Length` would be wrong. The proxy asks for `Accept-Encoding: identity` and drops `Content-Length` if the body was compressed anyway.
- With a `Range` header, the Fetch spec makes `fetch()` add `Accept-Encoding: identity` itself; adding it too sent the header twice. Found by a test that echoes upstream headers.
- `new URL()` normalises odd address forms (`http://2130706433/` becomes `127.0.0.1`, `[::ffff:127.0.0.1]` becomes `[::ffff:7f00:1]`), so the address check runs on the normalised hostname and unmaps IPv4-mapped IPv6.

**Known limits**

- A DNS name that resolves to a private address is not caught (that would need resolving the name and pinning the connection to the checked IP). Acceptable for a local development tool; another reason not to host the proxy publicly.
