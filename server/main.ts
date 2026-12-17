import { createServer } from 'node:http';
import { createProxyHandler } from './proxy.ts';

const port = Number(process.env.PORT ?? 8787);
// Loopback only by default: the proxy fetches whatever URL it is given, so it
// should not be open to the rest of the network unless asked (HOST=0.0.0.0).
const host = process.env.HOST ?? '127.0.0.1';
const handleProxy = createProxyHandler();

const server = createServer((req, res) => {
  const { pathname } = new URL(req.url ?? '/', 'http://proxy.local');
  if (pathname === '/proxy') {
    void handleProxy(req, res);
    return;
  }
  res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
  res.end('Not found. Use /proxy?url=<http(s) URL>');
});

server.listen(port, host, () => {
  console.log(`Proxy listening on http://${host}:${port}/proxy?url=`);
});
