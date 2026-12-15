import { createServer } from 'node:http';
import { createProxyHandler } from './proxy.ts';

const port = Number(process.env.PORT ?? 8787);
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

server.listen(port, () => {
  console.log(`Proxy listening on http://localhost:${port}/proxy?url=`);
});
