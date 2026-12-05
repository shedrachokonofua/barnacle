// Tiny static server for the tests (and for scripts/capture.mjs): serves site/ at /, tests/fixtures/ at
// /fixtures/, answers POST /feedback like a pop form would, and returns 404 JSON for /api/*.
//
//   node tests/server.mjs [port]     # default 8888
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const SITE = fileURLToPath(new URL('../site/', import.meta.url));
const FIXTURES = fileURLToPath(new URL('./fixtures/', import.meta.url));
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
    const fx = url.pathname.startsWith('/fixtures/');
    const f = await file(fx ? FIXTURES : SITE, fx ? url.pathname.slice(10) : url.pathname === '/' ? 'index.html' : url.pathname.slice(1));
    if (!f) return send(404, 'not found');
    send(200, f.body, f.type, { 'access-control-allow-origin': '*' });
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  return { origin, posts, close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const s = await startServer(Number(process.argv[2] || 8888));
  console.log('barnacle test server on ' + s.origin);
}
