# Blue Line

A TV-style video podcast player for the web. Paste a podcast RSS feed, move through episodes with the arrow keys, and play them through a hand-written Media Source Extensions player.

Work in progress.

## Running

Requires Node.js 24 or newer.

```sh
npm install
npm run dev     # app + feed/media proxy at http://localhost:5173
npm test
npm run proxy   # proxy alone, on port 8787 (PORT to override)
```

## The proxy

Many podcast hosts don't allow cross-origin requests, so the browser can't fetch their feeds directly. `GET /proxy?url=<http(s) URL>` fetches the URL and streams it back, passing through `Range` requests and the headers a media player needs. It stores nothing, and refuses local and private-network addresses.
