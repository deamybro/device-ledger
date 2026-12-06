/**
 * Bundles web/ into a single self-contained dist/deweb/index.html file
 * suitable for TapeOut DeWEB (SiteRegistry) or static fallback hosting.
 *
 * Enforces TapeKit TAP-10 "100% on-chain" static scan rules:
 *  - zero external http/https/ws/ftp or // URLs in HTML attributes or CSS
 *  - hash-based Content-Security-Policy allowing only configured X Layer RPCs
 *  - writes dist/deweb.manifest.json with file SHA-256 and embedded contract pins
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB = path.join(ROOT, 'web');
const OUT = path.join(ROOT, 'dist', 'deweb');
const MANIFEST = path.join(ROOT, 'dist', 'deweb.manifest.json');
const MAX_CHUNK = 24_000;
const MAX_CHUNKS = 350;

const sha256Hex = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const sha256B64 = (str) => crypto.createHash('sha256').update(str, 'utf8').digest('base64');

function fail(msg) {
  console.error('BUILD FAILED: ' + msg);
  process.exit(1);
}

function readWeb(rel) {
  return fs.readFileSync(path.join(WEB, rel), 'utf8');
}

function loadBuildConfig() {
  const base = JSON.parse(readWeb('config.json'));
  const target = process.env.DEPLOYMENT || 'xlayer';
  const depPath = path.join(ROOT, 'deployments', `${target}.json`);
  if (fs.existsSync(depPath)) {
    const dep = JSON.parse(fs.readFileSync(depPath, 'utf8'));
    if (dep.chainId) base.chainId = Number(dep.chainId);
    if (dep.rpcUrl) base.rpcUrls = [dep.rpcUrl];
    if (dep.rpcUrls) base.rpcUrls = dep.rpcUrls;
    if (dep.processor) base.processor = dep.processor;
    if (dep.circuitId !== undefined && dep.circuitId !== null) base.circuitId = String(dep.circuitId);
    if (dep.expectedNetlistHash) base.expectedNetlistHash = dep.expectedNetlistHash;
    if (dep.deviceLedger) base.deviceLedger = dep.deviceLedger;
    if (dep.dewebUrl) base.dewebUrl = dep.dewebUrl;
  }
  return { config: base, target };
}

function stripExportsAndImports(src) {
  return src
    .replace(/^import\s+\{[\s\S]*?\}\s+from\s+['"][^'"]+['"];\s*\r?\n?/gm, '')
    .replace(/^export\s+(?=(?:async\s+)?(?:function|const|let|class)\s+)/gm, '');
}

function runTapeKitPurityCheck(htmlText) {
  const ATTR = /\b(?:src|href|action|poster|data|formaction|background)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
  const SRCSET = /\bsrcset\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
  const CSS_URL = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]*))\s*\)/gi;
  const CSS_IMPORT = /@import\s+(?:"([^"]*)"|'([^']*)')/gi;
  const META_REFRESH = /<meta[^>]+http-equiv\s*=\s*["']?refresh[^>]*content\s*=\s*["'][^"']*url=([^"'>\s]+)/gi;
  const isExternal = (u) => /^(?:https?|wss?|ftp):/i.test(u.trim()) || u.trim().startsWith('//');

  const external = [];
  for (const re of [ATTR, SRCSET, CSS_URL, CSS_IMPORT, META_REFRESH]) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(htmlText))) {
      const val = (m[1] ?? m[2] ?? m[3] ?? '').trim();
      if (!val) continue;
      const items = re === SRCSET ? val.split(',').map((s) => s.trim().split(/\s+/)[0]) : [val];
      for (const item of items) {
        if (isExternal(item)) external.push(item);
      }
    }
  }
  if (external.length) {
    fail('TapeKit static purity check found external reference(s): ' + external.join(', '));
  }
}

function main() {
  const { config, target } = loadBuildConfig();
  const isFork = target === 'fork';
  if (!isFork) {
    for (const u of config.rpcUrls) {
      if (!/^https:\/\//.test(u)) fail('Non-fork DeWEB build requires https RPC URLs, got: ' + u);
    }
  }

  const css = readWeb('src/styles.css')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .join('\n');

  const modules = ['src/keccak.js', 'src/tap02.js', 'src/qr.js', 'src/chain.js', 'src/app.js'];
  let combinedJs = modules.map((m) => stripExportsAndImports(readWeb(m))).join('\n\n');

  const fetchSnippet = "await (await fetch('./config.json', { cache: 'no-store' })).json()";
  if (!combinedJs.includes(fetchSnippet)) {
    fail('Expected config.json fetch call in web/src/app.js');
  }
  combinedJs = combinedJs.replace(fetchSnippet, JSON.stringify(config));

  if (/<\/script/i.test(combinedJs)) fail('Inline script contains </script>');

  const tmpDir = fs.mkdtempSync(path.join(ROOT, '.tmp-deweb-'));
  const tmpFile = path.join(tmpDir, 'bundle.mjs');
  try {
    fs.writeFileSync(tmpFile, combinedJs);
    execFileSync(process.execPath, ['--check', tmpFile], { stdio: 'pipe' });
  } catch (e) {
    fail('Bundled JS syntax check failed: ' + (e.stderr?.toString() || e.message));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const rpcOrigins = [...new Set(config.rpcUrls.map((u) => new URL(u).origin))].join(' ');
  const csp = [
    "default-src 'none'",
    `script-src 'sha256-${sha256B64(combinedJs)}'`,
    `style-src 'sha256-${sha256B64(css)}'`,
    "img-src 'self' data:",
    `connect-src ${rpcOrigins}`,
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');

  let html = readWeb('index.html');
  html = html.replace(/<meta http-equiv="Content-Security-Policy" content="[^"]*"\s*\/>/, () =>
    `<meta http-equiv="Content-Security-Policy" content="${csp}" />`
  );
  html = html.replace('<link rel="stylesheet" href="src/styles.css" />', () => `<style>${css}</style>`);
  html = html.replace('<script type="module" src="src/app.js"></script>', () => `<script type="module">${combinedJs}</script>`);

  runTapeKitPurityCheck(html);

  const bytes = Buffer.from(html, 'utf8');
  if (bytes.length > MAX_CHUNK * MAX_CHUNKS) {
    fail(`Built index.html (${bytes.length} bytes) exceeds SiteRegistry max size`);
  }

  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'index.html'), bytes);

  const sha = sha256Hex(bytes);
  const chunks = Math.ceil(bytes.length / MAX_CHUNK);
  const manifest = {
    deployment: target,
    builtAt: new Date().toISOString(),
    embedded: {
      chainId: config.chainId,
      processor: config.processor || null,
      circuitId: config.circuitId || null,
      deviceLedger: config.deviceLedger || null,
      dewebUrl: config.dewebUrl || null,
    },
    files: {
      'index.html': {
        bytes: bytes.length,
        chunks,
        sha256: '0x' + sha,
      },
    },
  };
  fs.writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2) + '\n');
  console.log(`Built DeWEB bundle (${target}): dist/deweb/index.html = ${bytes.length} bytes (${chunks} chunk(s)), sha256=0x${sha}`);
}

main();
