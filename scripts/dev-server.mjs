/**
 * Zero-dependency static dev server for testing DeviceLedger web/ or dist/deweb/.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVE_DIR = process.argv.includes('--dist') ? path.join(ROOT, 'dist', 'deweb') : path.join(ROOT, 'web');
const PORT = Number(process.env.PORT || 4173);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  let rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  let full = path.join(SERVE_DIR, rel);
  if (!full.startsWith(SERVE_DIR) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
    full = path.join(SERVE_DIR, 'index.html');
  }
  const ext = path.extname(full);
  res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream', 'cache-control': 'no-store' });
  fs.createReadStream(full).pipe(res);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`DeviceLedger serving ${path.relative(ROOT, SERVE_DIR)} at http://127.0.0.1:${PORT}/`);
});
