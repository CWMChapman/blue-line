# Blue Line

An HLS video player for TVs, written for the web without a player library. It runs in a browser and as an installed app on a 2021 Samsung TV, and it plays Apple's HLS test streams and video podcasts.

Paste a podcast feed, move through episodes with the arrow keys, Enter and Back (or a TV remote), and play them. Video episodes published as HLS play through a player written from scratch on Media Source Extensions: playlist parsing, segment loading, buffer management, adaptive bitrate, and an MPEG-TS → fragmented MP4 transmuxer. No hls.js, Shaka or dash.js.

```sh
npm install
npm run dev          # http://localhost:5173, with the feed/media proxy at /proxy
```

Open the **Blue Line demo** card to try three of Apple's public HLS test streams, each taking a different path through the player. The cards after it are MacStories video podcasts (AppStories, MacStories Unwind, NPC), which publish HLS video in `<podcast:alternateEnclosure>`, so no feed address has to be typed with a remote. Or enter any other feed. Press **I** (▲ on a remote) during playback for the stats panel.

## What it does

- **Feeds**: RSS 2.0 with the iTunes and Podcasting 2.0 namespaces. Each episode gets its best source: HLS (from `<enclosure>` or `<podcast:alternateEnclosure>`), then MP4 video, then audio.
- **HLS through MSE**: fMP4 segments pass straight through; MPEG-TS video and packed AAC audio are transmuxed to fMP4 in the browser. Separate audio renditions get their own SourceBuffer. Byte-range segments are supported.
- **Adaptive bitrate**: throughput estimated per segment, renditions switched down at once and up step by step.
- **Everything else**: MP4 video and audio episodes play in the media element directly; Safari without MSE uses its native HLS.
- **TV interface**: one focused item, arrow keys and remote key codes (Tizen, webOS), Back to return with focus restored, a 1920×1080 layout with a safe area, a live region announcing the focused episode, reduced-motion support, English and Danish (`?lang=da`).
- **Old engines**: a legacy bundle (Babel + core-js + small DOM shims, targeting Chrome 53) for engines that fail Vite's modern-browser check. Chromium 76 on a 2021 Samsung TV fails it, so the TV runs the legacy bundle.

## How it fits together

```mermaid
flowchart LR
  feed[RSS feed] -->|fetch, or /proxy if CORS refuses| parser[Feed parser]
  parser --> ui[TV interface]
  ui -->|HLS| player[HLS player]
  ui -->|MP4 / audio| element[video element]
  player -->|playlists| hls[Playlist parser]
  player -->|fMP4 segments| queues[SourceBuffer queues]
  player -->|TS / packed AAC| tx[Transmuxer] -->|fMP4| queues
  player --> abr[ABR]
  queues --> mse[MediaSource] --> element
```

| Path                  | Example             | What happens                                                            |
| --------------------- | ------------------- | ----------------------------------------------------------------------- |
| fMP4, separate audio  | Apple advanced fMP4 | Init segment from `EXT-X-MAP`, byte-range segments appended as they are |
| TS video + packed AAC | Apple advanced TS   | TS demuxed, H.264 and ADTS repackaged as fMP4; ID3 timestamp on audio   |
| Muxed TS              | Apple BipBop        | One TS stream feeds both the video and audio SourceBuffers              |
| TS video + TS audio   | AppStories          | Two TS streams, two transmuxers, one shared clock                       |
| MP4 / audio enclosure | most podcasts       | `<video src>`, no MSE                                                   |

### The player (`src/player`)

- **Startup**: parse the master playlist, drop renditions the browser cannot decode, pick the audio rendition, load the media playlists, then fetch the first segment of each stream _before_ creating SourceBuffers. With TS, the exact codecs are only known after transmuxing, and every SourceBuffer must exist before the first append. The earliest media timestamp becomes `timestampOffset`, so media time lines up with playlist time.
- **The loop** (every 250 ms): keep 30 s buffered (judged by the furthest track, so a hole in one track cannot cause a runaway download), evict beyond a 20 s back buffer, jump small gaps, and call `endOfStream()` at the end.
- **ABR** (`abr.ts`): two duration-weighted EWMAs of throughput (3 s and 9 s half-lives, bias-corrected), taking the lower: the same estimator design as hls.js and Shaka Player. Switch down immediately, to the lowest rendition if the buffer is nearly empty. Switch up one step at a time, only with 10 s buffered and 8 s since the last switch.
- **Seeking**: abort in-flight requests, drop queued appends, flush the buffers if the target is not buffered, and resume from the segment at the new time.
- **Errors**: `QuotaExceededError` evicts harder and retries; failed segments retry with backoff; fatal errors surface in the player.
- **`BufferQueue`** serialises SourceBuffer operations, since a SourceBuffer accepts one at a time.

### The transmuxer (`src/transmux`)

- **TS demuxer**: PAT → PMT → elementary streams, PES reassembly across 188-byte packets, 33-bit timestamps.
- **H.264**: Annex B parsing, SPS parsing (size and codec string, including cropping and High-profile fields), `avcC`, length-prefixed samples.
- **AAC**: ADTS frames, AudioSpecificConfig, and Apple's packed-audio ID3 timestamp.
- **fMP4 writer**: `ftyp`/`moov` init segments and `moof`/`mdat` fragments with per-sample duration, flags and composition offsets.

PES packets do not have to line up with frames, and real streams take advantage of that. A PES can start with the end of the previous frame, a start code can straddle two PES packets, and ADTS frames can cross PES boundaries. So video is split into access units at AUD NAL units across the whole elementary stream, and audio is parsed as one stream; each frame takes the timestamp of the PES it starts in.

## The proxy

Many podcast hosts don't allow cross-origin reads. `GET /proxy?url=<http(s) URL>` fetches the URL and streams it back, passing `Range` through, forwarding only media headers, and storing nothing. It refuses local and private addresses, including through redirects. The app tries each host directly first and only uses the proxy for hosts that refuse.

The proxy runs inside the dev server, or standalone with `npm run proxy`. Standalone, it listens on this machine only (`127.0.0.1`) unless `HOST` says otherwise, and sends CORS headers so an app on another origin can use it; inside the dev server it is same-origin and sends none. A static production build has no proxy unless `VITE_PROXY_BASE` points at one. The demo feed and its streams need none.

## Commands

```sh
npm run dev        # dev server with the proxy, on this machine only
npm run dev:lan    # the same, also on the LAN (to open it from a TV or phone)
npm test           # unit tests (Vitest)
npm run test:e2e   # end-to-end in installed Chrome; streams Apple's test streams
npm run build      # type-check, then modern and legacy bundles in dist/
npm run preview    # serve dist/
npm run build:tv   # the same build with relative paths, in dist-tv/
npm run tv         # build, sign and install on a Samsung TV (see below)
npm run proxy      # proxy alone on HOST:PORT (default 127.0.0.1:8787)
npm run lint       # ESLint and Prettier
```

GitHub Actions runs lint, the unit tests and the build on every pull request (`.github/workflows/ci.yml`). The end-to-end tests need installed Chrome and stream over the network, so they are run locally.

End-to-end tests use installed Google Chrome, because Playwright's bundled Chromium has no H.264/AAC decoders.

## Run on a Samsung TV

Blue Line installs as a Tizen web app on Samsung TVs from 2021 (Tizen 6.0) on.

1. Install Tizen Studio with the TV Extensions and the Samsung Certificate Extension.
2. Turn on Developer Mode on the TV (Apps, then 1 2 3 4 5 on the remote) with this computer's IP address, and restart the TV.
3. Connect to it: `sdb connect <TV IP>`, then `sdb devices` shows its serial.
4. In Certificate Manager, make a Samsung TV certificate profile whose distributor certificate includes the TV's DUID.
5. Build, sign, install and launch:

```sh
TIZEN_PROFILE=<profile> TV_TARGET=<serial> TIZEN_STUDIO=<Tizen Studio folder> npm run tv
```

`npm run build:tv` builds into `dist-tv/` with relative asset paths, which a packaged app needs. `tizen/config.xml` asks for Tizen 6.0 or later: a TV refuses an app that requires a newer version than it runs. The deploy script renames the package to `BlueLine.wgt`, because the TV fails to install a file whose name contains a space.

## Keys

| Key               | Remote                        | Action                                      |
| ----------------- | ----------------------------- | ------------------------------------------- |
| Arrows            | D-pad                         | Move focus; in the player, ◀ −10 s, ▶ +30 s |
| Enter             | OK                            | Open, play/pause                            |
| Escape, Backspace | Back (Tizen 10009, webOS 461) | Back                                        |
| Space             | Play/Pause                    | Play/pause                                  |
| I, Up (player)    | Info, color keys, ▲           | Stats panel                                 |

On a Samsung TV, keys other than the D-pad, OK and Back reach the app only once it registers them (`src/ui/tizen.ts`), so the app registers the media, Info and color keys at startup.

## How it's built

I set up the project and its rules, then had Claude Code write the first version of the app in one go, so I could see the whole thing working early. Since then every change has gone through a pull request that I review and merge, with CI running lint, unit tests and the build, and I test the app on a 2021 Samsung TV.

## Testing

- **Unit tests** (Vitest): feed parsing on hand-written fixtures; playlist parsing; ABR decisions from scripted throughput and buffer sequences; buffer arithmetic; focus movement and key mapping. The transmuxer is tested on synthetic data built in `test/helpers/synth.ts`: TS packets, SPS bitstreams, ADTS frames and ID3 tags. No real media is in the repo.
- **End-to-end** (Playwright): keyboard navigation, and playback through each MSE path, checked to advance past segment boundaries and after seeks.

## Limits

Out of scope: DRM/EME, live streams, DASH, subtitles, YouTube, accounts, any server storage.

Known limits: HEVC and AC-3/E-AC-3 in TS segments are not transmuxed (fMP4 with those codecs plays where the browser supports them). Discontinuities are not handled. The proxy does not catch DNS names that resolve to private addresses, which is one reason it is meant for local use and not public hosting.

## Layout

```
server/            pass-through proxy (Node, run as TypeScript directly)
src/feed/          RSS parsing, source selection, loading
src/net/           fetch with per-origin proxy fallback
src/hls/           playlist parser
src/transmux/      TS demuxer, H.264, AAC, fMP4 writer and reader
src/player/        MSE player, SourceBuffer queue, buffer maths, ABR
src/ui/            screens, focus, keys, formatting, strings
src/demo-feed.xml  the demo feed, built into the bundle
public/demo/       the demo feed's artwork
test/  e2e/        unit and end-to-end tests
```
