# Notes

What was built in each milestone and what was hard.

## M0: skeleton and proxy

**Built**

- Vite + TypeScript (strict) + Vitest + ESLint + Prettier. Server code runs in Node directly via type stripping, so there is no build step or extra runner for the proxy.
- `GET /proxy?url=...`: one handler (`server/proxy.ts`), mounted both in the Vite dev server and in a standalone `node:http` server (`npm run proxy`), which listens on loopback unless `HOST` is set.
  - Passes GET, HEAD and `Range` through and streams the body back, forwarding only `Content-Type`, `Content-Length`, `Content-Range` and `Accept-Ranges`, plus CORS headers (standalone only; in the dev server the app is same-origin, and without them another site cannot read through the proxy).
  - Sends nothing else upstream: no cookies or credentials from the browser.
  - Timeout on time-to-headers only (a long media body is fine); 504 on timeout, 502 on network errors, upstream statuses passed through.
  - Cancels the upstream fetch when the browser disconnects, so aborted segment requests (seeks, quality switches) don't keep downloading.

**Tricky bits**

- `fetch()` follows redirects by itself, which would let a public URL redirect the proxy to `127.0.0.1`. Redirects are followed by hand (`redirect: 'manual'`, at most 5 hops) and every hop is validated. Real feeds need this: an AppStories playlist goes through three tracking redirects.
- `fetch()` decompresses gzip bodies, so the upstream `Content-Length` would be wrong. The proxy asks for `Accept-Encoding: identity` and drops `Content-Length` if the body was compressed anyway.
- With a `Range` header, the Fetch spec makes `fetch()` add `Accept-Encoding: identity` itself; adding it too sent the header twice. Found by a test that echoes upstream headers.
- `new URL()` normalises odd address forms (`http://2130706433/` becomes `127.0.0.1`, `[::ffff:127.0.0.1]` becomes `[::ffff:7f00:1]`), so the address check runs on the normalised hostname and unmaps IPv4-mapped IPv6.

**Known limits**

- A DNS name that resolves to a private address is not caught (that would need resolving the name and pinning the connection to the checked IP). Fixed later; see "Proxy: DNS names" below.

## M1: feeds

**Built**

- RSS 2.0 parser on `DOMParser`, matching tags by namespace URI (so `itunes:` and `podcast:` work under any prefix). Best source per episode: HLS from `<enclosure>` or `<podcast:alternateEnclosure>`, then video, then audio.
- `Net`: fetch directly, and on a CORS-style failure switch that origin to the proxy.

**Tricky bits**

- RFC 822 dates are parsed by hand: engines disagree on what `Date.parse` accepts, and feeds use `PST`, missing weekdays and single-digit days. Checked against six large real feeds: every date and duration parsed.
- Turning each description's HTML into text made parsing slow (1.4 s for a 1,600-item feed in jsdom). Descriptions now stay as markup and are converted only for the focused episode: about 4× faster, and the right shape for TV hardware.
- Most video podcasts publish only MP3 in RSS; the video is on YouTube. Transistor-hosted shows are the exception: HLS in `<podcast:alternateEnclosure>`, with open CORS.

## M3: playlists

**Built**

- Master playlists (variants, audio renditions, including URI-less ones whose audio is muxed in) and media playlists (running start times, sequence numbers, `EXT-X-MAP`, byte ranges, discontinuities). Attribute lists are scanned with a regex, since quoted values contain commas.

**Tricky bits**

- An `EXT-X-BYTERANGE` without an offset continues from the end of the previous range of the same resource.
- Apple's advanced streams list every variant three times, once per audio group (AAC, AC-3, E-AC-3). Selection drops what the browser cannot decode, then de-duplicates.

## M4–M5: player and ABR

**Built**

- `HlsPlayer` with one SourceBuffer per track kind, a `BufferQueue` per SourceBuffer, a 250 ms loop for loading and eviction, ABR before each main segment, seeking, retries and quota handling.

**Tricky bits**

- All SourceBuffers must exist before the first append, but with TS the codecs are only known after transmuxing. So the first segment of every stream is fetched and processed before any SourceBuffer is created.
- Media timestamps rarely start at zero (TS streams start at 1.4 s or 10 s). The earliest start across streams becomes a shared `timestampOffset`, so no track gets negative timestamps.
- Buffer-ahead has to be judged per purpose: the _shortest_ track for ABR (that is what stalls playback), the _furthest_ for deciding to load (a hole in one track otherwise means downloading forever: video buffered 542 s once).
- Gap jumping is needed during seeks too: a seek to 120.000 when video starts at 120.077 never completes on its own. The check must be strict; a tolerant "is buffered" said yes and skipped the jump.
- MSE fires `error` and then `updateend` for a failed append; the queue must not resolve the next operation on that `updateend`.
- ABR test expectation was wrong at first, not the code: with an 8 s cooldown and 6 s segments, the climb is one step every other segment.

## M6: transmuxer

**Built**

- TS demuxer, H.264 (Annex B, SPS, `avcC`), AAC (ADTS, AudioSpecificConfig, packed-audio ID3 timestamps), fMP4 writer and a small fMP4 reader. Tested with synthetic TS packets and bitstreams built in `test/helpers/synth.ts`.

**Tricky bits (all found by playing real streams in Chrome)**

- _PES packets don't line up with frames._ Apple's BipBop stream starts PES packets with the tail of the previous frame, sometimes a whole slice before the next frame's AUD. Parsing PES by PES truncated frames, and Chrome's decoder failed on the first one. Fix: parse the elementary stream as one byte stream, split access units at AUD NAL units, and give each the timestamps of the PES it starts in.
- _ADTS frames cross PES boundaries too._ Per-PES parsing lost one frame in sixteen: about 0.6 s of audio per segment, a hole at every boundary. The "junk zeros" at the start of each PES were the end of the previous frame. Same fix: one stream.
- HE-AAC signals the core sample rate (22.05 kHz) in ADTS, so a frame is 46 ms, not 23 ms. A debugging script that assumed 44.1 kHz briefly pointed the wrong way.
- An audio PES cut off by the end of a segment is held and completed with the next segment's first bytes.
- The very first segment after a seek must start with a keyframe; frames before it are dropped.

## M2: TV interface

**Built**

- A stack of three screens (home, episodes, player), a key dispatcher mapping keys and remote codes to actions, roving focus on a grid, a live region, Intl formatting with Danish strings, and a stats panel.

**Tricky bits**

- Old engines predate `KeyboardEvent.key`, so `keyCode` comes first. In a text field, editing keys (left/right, Backspace, Space) stay with the field.
- The CSS avoids custom properties, flex `gap`, `clamp()`, `inset` and `aspect-ratio` (square artwork uses the padding-bottom trick), so the same stylesheet works in old TV engines.
- Large feeds (1,600 episodes) render 40 rows at a time as focus moves down.

## M7: old engines and performance

**Built**

- A legacy bundle via `@vitejs/plugin-legacy` (target Chrome 53), plus shims for `append`, `replaceChildren` and `AbortController`, which core-js does not cover. Checked by force-loading the legacy bundle in Chrome. Not yet checked on a real old engine. (Later: it runs as an installed app on a 2021 Samsung TV, Chromium 76.)
- Bundle sizes: modern 56 KB (21 KB gzip); legacy 65 KB plus 125 KB of polyfills, loaded by engines that fail Vite's modern-browser check. That check needs `import.meta.resolve` (Chrome 105), and the modern bundle uses ES2020 syntax such as `??` and `?.` (Chrome 80), so Chromium 76 gets the legacy bundle even though it has ES modules.
- `BigInt` is avoided (64-bit MP4 fields are read as two 32-bit halves), since old engines lack it.

**Profiling run**

An AppStories episode (TS video plus TS audio, both transmuxed) in Chrome at 4× speed for 9 minutes, which is about 34 minutes of content. Every 30 s: forced GC, then the JS heap, DOM nodes, event listeners and buffered ranges.

| Content time | JS heap | DOM nodes | Listeners | Buffered    |
| ------------ | ------- | --------- | --------- | ----------- |
| 0:02         | 3.0 MB  | 626       | 123       | 0–36 s      |
| 10:02        | 3.3 MB  | 626       | 123       | 581–631 s   |
| 20:03        | 3.2 MB  | 626       | 123       | 1181–1231 s |
| 34:03        | 3.3 MB  | 626       | 123       | 2022–2076 s |

The heap is flat, nothing leaks, and the buffer stays a window of about 20 s behind and 30 s ahead of the playhead: eviction works. Dropped frames were about 50%, an artefact of rendering at 4× in headless Chrome, not of the player. A Performance trace across an ABR switch is still to do.

## M8: polish

- README with architecture, the playback paths, commands, keys and limits.
- Playwright end-to-end tests in installed Chrome (Playwright's Chromium lacks H.264/AAC).
- Not done here: publishing the repo, hosting the static demo, and the screen recording.

## Player unit tests

**Built**

- `test/helpers/fake-mse.ts`: a fake `MediaSource` and `SourceBuffer` that work out buffered ranges from the fMP4 they are given (`tfdt` start, `trun` duration, `timestampOffset`), a fake video element whose clock only moves when the test moves it, and a fake network that serves synthetic HLS ladders and delays each response by size ÷ bandwidth. Runs on Vitest fake timers, so a minute of playback takes milliseconds.
- `test/player/hls-player.test.ts` (21 tests): startup, timestamp offset, buffer target, separate audio, eviction, end of stream, gap jumping, seeking inside and outside the buffer, ABR up and down, continuity across a switch, retries, giving up, quota handling, decode errors, teardown.
- `test/player/buffer-queue.test.ts` (6 tests): ordering, decode errors, cancellation, drain, quota.

**Found while testing**

- After `endOfStream()`, every eviction `remove()` reopens the MediaSource (as the MSE spec says), and the next tick calls `endOfStream()` again. Harmless, but it means `ended` toggles while the last 30 s play. A fix would stop evicting once the stream has ended, or only re-end when something new was appended.
- A quality switch that is waiting for its playlist can overlap a seek, so two loads can briefly run for the main stream. Worth a fix, not yet changed.
- A gap jump is a seek, and seeks aborted the in-flight segment download and fetched it again. Fixed later: see "Seeks inside the buffer".

## Proxy: DNS names

**Built**

- The dev server listens on loopback only; `npm run dev:lan` opts in to the LAN. Before, `npm run dev` always listened on the LAN, so any machine on the network could use the proxy.
- The proxy sends requests with `http.request` and a `lookup` of its own (`createCheckedLookup` in `server/proxy-core.ts`) instead of `fetch()`. It resolves every name, refuses it with 403 if any address is local or private, and hands the socket only the addresses it checked. A name that resolves to `127.0.0.1` or a LAN address no longer gets through, on the first request or after a redirect.

**Tricky bits**

- Checking the name with `dns.lookup` and then calling `fetch()` would resolve it twice: with a short TTL, a name can answer with a public address for the check and a private one for the connection (DNS rebinding). Node's `fetch()` takes no `lookup`, and pinning it would need undici's `Agent`, a new dependency. `http.request` takes a `lookup`, and the socket connects to what it returns.
- Node tries IPv4 and IPv6 in turn (`autoSelectFamily`), and then calls `lookup` with `all: true` and expects an array, so the lookup answers in both forms.
- `dns.lookup` reports IPv4-mapped addresses dotted (`::ffff:127.0.0.1`), unlike `new URL()` (`::ffff:7f00:1`); the address check unmaps both.
- `fetch()` decompressed bodies and `http.request` does not. The proxy asks for `Accept-Encoding: identity`, and if a host compresses anyway it passes the body on as it came, with `Content-Encoding` and the matching `Content-Length`, for the browser to decode.
- The tests replace the resolver and the address check (`resolve` and `isBlockedAddress` options), so they map names such as `lan.test` to private addresses without real DNS. Checked by hand against real DNS: `127.0.0.1.nip.io` and `localtest.me` get 403, and `example.com` and Apple's test streams come through over HTTPS.

## Seeks inside the buffer

**Fixed**

- Every seek aborted each stream's download and then chose the next segment again. When the target was already buffered, that was usually the segment being downloaded, so gap jumps and short seeks inside the buffer fetched it twice, and ABR got a cut-short sample. Each stream now records which segment its load is fetching, and a seek inside the buffer keeps a load of the segment that comes next.

**Tricky bits**

- "Inside the buffer" is not enough to keep the load: a seek back to just before a hole in the buffer needs the segment that fills the hole first, so that case still aborts. A test pins it down.
- A load can still be waiting on a quality switch's playlist and not have chosen its segment yet. It is kept and only given the new `nextIndex`, which it reads once the playlist arrives.
