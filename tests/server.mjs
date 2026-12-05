// Tiny static server for the tests (and for scripts/capture.mjs): serves site/ at /, plus src/barnacle.js
// and vendor/ the way the pop build lays them out, tests/fixtures/ at /fixtures/, answers POST /feedback like a pop form would, and returns 404 JSON for /api/*.
//
//   node tests/server.mjs [port]     # default 8888
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const SITE = fileURLToPath(new URL('../site/', import.meta.url));
const FIXTURES = fileURLToPath(new URL('./fixtures/', import.meta.url));
const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const VENDOR = fileURLToPath(new URL('../vendor/', import.meta.url));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };

async function file(root, rel) {
  const p = normalize(join(root, rel));
  if (!p.startsWith(root.endsWith(sep) ? root : root + sep)) return null; // no path traversal
  try { return { body: await readFile(p), type: TYPES[extname(p)] || 'application/octet-stream' }; } catch { return null; }
}

export async function startServer(port = 0) {
  const posts = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const send = (code, body, type = 'text/plain', headers = {}) => { res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', ...headers }); res.end(body); };
    if (req.method === 'POST') {
      const chunks = []; for await (const c of req) chunks.push(c);
      posts.push({ path: url.pathname, type: req.headers['content-type'] || '', body: Buffer.concat(chunks) });
      return send(200, 'ok');
    }
    if (url.pathname.startsWith('/api/')) return send(url.pathname === '/api/ok' ? 200 : 404, '{"error":"not found"}', 'application/json');
    const path = url.pathname;
    const f = path.startsWith('/fixtures/') ? await file(FIXTURES, path.slice(10))
      : path.startsWith('/vendor/') ? await file(VENDOR, path.slice(8))
      : path === '/barnacle.js' ? await file(SRC, 'barnacle.js')
      : await file(SITE, path === '/' ? 'index.html' : path.slice(1));
    if (!f) return send(404, 'not found');
    send(200, f.body, f.type, { 'access-control-allow-origin': '*' });
  });
  // WebSocket echo-less endpoint: /ws accepts and answers the client's close frame, /ws/drop hangs up right after the handshake.
  server.on('upgrade', (req, socket) => {
    socket.on('error', () => {});
    const key = req.headers['sec-websocket-key'];
    const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write(['HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade', 'Sec-WebSocket-Accept: ' + accept, '', ''].join('\r\n'));
    if (req.url.startsWith('/ws/drop')) return void setTimeout(() => socket.destroy(), 20);
    socket.on('data', () => { socket.end(Buffer.from([0x88, 2, 0x03, 0xe8])); }); // close frame, code 1000
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  return { origin, posts, close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const s = await startServer(Number(process.argv[2] || 8888));
  console.log('barnacle test server on ' + s.origin);
}
