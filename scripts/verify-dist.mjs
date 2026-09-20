#!/usr/bin/env node
// Verifies the production bundle and writes dist/MANIFEST.json (version, commit, pdf.js version
// and the SHA-256 of every file) so a deployed copy can be compared with a rebuild of the same
// commit. Run automatically by `pnpm build`.
import { createHash } from 'node:crypto';
import { execSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const dist = path.join(root, 'dist');
const require = createRequire(import.meta.url);
const pdfjsVersion = require('pdfjs-dist/package.json').version;
const packageJson = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const problems = [];
const check = (condition, message) => {
  if (!condition) problems.push(message);
};

function walk(directory, out = []) {
  for (const entry of readdirSync(directory)) {
    const full = path.join(directory, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

const exists = (relative) => {
  try {
    return statSync(path.join(dist, relative)).isFile();
  } catch {
    return false;
  }
};

const files = walk(dist)
  .map((file) => path.relative(dist, file).split(path.sep).join('/'))
  .filter((file) => file !== 'MANIFEST.json')
  .sort();

// Entry files with fixed names, referenced by the site page and the sync script.
for (const required of ['index.html', 'app.js', 'app.css'])
  check(exists(required), `missing ${required}`);
check(
  files.some((file) => /^chunks\/pdf\.worker-[\w-]+\.js$/u.test(file)),
  'pdf.js worker chunk missing',
);
check(
  files.some((file) => /^chunks\/scan\.worker-[\w-]+\.js$/u.test(file)),
  'scan worker chunk missing',
);

// pdf.js runtime assets: fonts, CMaps and the JavaScript fallback decoders (useWasm is false).
const fonts = files.filter(
  (file) => file.startsWith('pdfjs/standard_fonts/') && /\.(?:pfb|ttf)$/u.test(file),
);
check(fonts.length >= 14, `too few standard fonts (${fonts.length})`);
check(
  exists('pdfjs/standard_fonts/LICENSE_FOXIT') && exists('pdfjs/standard_fonts/LICENSE_LIBERATION'),
  'font licences missing',
);
check(
  files.filter((file) => file.startsWith('pdfjs/cmaps/') && file.endsWith('.bcmap')).length >= 160,
  'too few CMaps',
);
for (const fallback of ['jbig2_nowasm_fallback.js', 'openjpeg_nowasm_fallback.js']) {
  check(exists(`pdfjs/wasm/${fallback}`), `missing pdfjs/wasm/${fallback}`);
}
for (const licence of [
  'LICENSE_JBIG2',
  'LICENSE_OPENJPEG',
  'LICENSE_PDFJS_JBIG2',
  'LICENSE_PDFJS_OPENJPEG',
]) {
  check(exists(`pdfjs/wasm/${licence}`), `missing pdfjs/wasm/${licence}`);
}
check(
  !files.some((file) => file.endsWith('.wasm')),
  'WebAssembly files should not ship (useWasm is false)',
);
check(!files.some((file) => file.endsWith('.map')), 'source maps should not ship');

// index.html: no inline scripts or handlers, every local reference resolves, CSP meta present.
const html = readFileSync(path.join(dist, 'index.html'), 'utf8');
const base = process.env.CHECKER_BASE ?? '/';
for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gu)) {
  check(/\bsrc=/u.test(match[1]), 'inline <script> found in index.html');
  check(match[2].trim() === '', 'script element with a body found in index.html');
}
for (const match of html.matchAll(/(?:src|href)="([^"]+)"/gu)) {
  const url = match[1];
  if (/^(?:https?:)?\/\//u.test(url) || url.startsWith('mailto:') || url.startsWith('#')) continue;
  const relative = url.startsWith(base) ? url.slice(base.length) : url.replace(/^\//u, '');
  check(exists(relative), `index.html references ${url}, which is not in dist`);
}
check(/http-equiv="Content-Security-Policy"/u.test(html), 'CSP meta tag missing from index.html');
check(!/\son\w+="/u.test(html), 'inline event handler found in index.html');

// No dynamic code evaluation anywhere in the shipped JavaScript.
for (const file of files.filter((entry) => entry.endsWith('.js'))) {
  const source = readFileSync(path.join(dist, file), 'utf8');
  check(!/\beval\s*\(/u.test(source), `${file} calls eval()`);
  check(!/\bnew\s+Function\s*\(/u.test(source), `${file} uses new Function()`);
}

if (problems.length > 0) {
  console.error('verify-dist: FAILED');
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}

let commit = process.env.CHECKER_COMMIT;
if (!commit) {
  try {
    commit = execSync('git rev-parse HEAD', { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
  } catch {
    commit = 'unknown';
  }
}
const manifest = {
  name: packageJson.name,
  version: process.env.CHECKER_VERSION ?? packageJson.version,
  commit,
  pdfjsVersion,
  base,
  files: files.map((file) => {
    const bytes = readFileSync(path.join(dist, file));
    return {
      path: file,
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    };
  }),
};
writeFileSync(path.join(dist, 'MANIFEST.json'), `${JSON.stringify(manifest, null, 2)}\n`);
const total = manifest.files.reduce((sum, file) => sum + file.bytes, 0);
console.log(
  `verify-dist: OK — ${manifest.files.length} files, ${(total / 1024 / 1024).toFixed(2)} MB, version ${manifest.version}, commit ${commit}, pdf.js ${pdfjsVersion}`,
);
