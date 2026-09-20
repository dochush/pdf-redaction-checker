import { execSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';

// pdf.js loads standard fonts, CMaps and the JBIG2/JPEG 2000 JavaScript fallback decoders at run
// time. They are copied from the locked npm package into the build output so the deployed page
// never fetches anything from a third-party origin.
const pdfjsRoot = path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
const pdfjsAssets = new Map<string, Buffer>();
for (const directory of ['standard_fonts', 'cmaps']) {
  for (const name of readdirSync(path.join(pdfjsRoot, directory))) {
    pdfjsAssets.set(
      `pdfjs/${directory}/${name}`,
      readFileSync(path.join(pdfjsRoot, directory, name)),
    );
  }
}
for (const name of readdirSync(path.join(pdfjsRoot, 'wasm'))) {
  // useWasm is false in the browser, so only the JavaScript fallbacks and their licences ship.
  if (name.endsWith('_nowasm_fallback.js') || name.startsWith('LICENSE')) {
    pdfjsAssets.set(`pdfjs/wasm/${name}`, readFileSync(path.join(pdfjsRoot, 'wasm', name)));
  }
}

function bundledPdfjsAssets(base: string): Plugin {
  const prefix = base.endsWith('/') ? base : `${base}/`;
  return {
    name: 'bundled-pdfjs-assets',
    generateBundle() {
      for (const [fileName, source] of pdfjsAssets) {
        this.emitFile({ type: 'asset', fileName, source });
      }
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const url = request.url ?? '';
        const key = url.startsWith(prefix) ? url.slice(prefix.length).split('?')[0] : undefined;
        const source = key ? pdfjsAssets.get(key) : undefined;
        if (!source || request.method !== 'GET') return next();
        response.setHeader(
          'Content-Type',
          key?.endsWith('.js') ? 'text/javascript' : 'application/octet-stream',
        );
        response.setHeader('Cache-Control', 'no-store');
        response.end(source);
      });
    },
  };
}

const packageJson = JSON.parse(
  readFileSync(new URL('./package.json', import.meta.url), 'utf8'),
) as {
  version: string;
};
const gitCommit = (): string => {
  try {
    return (
      execSync('git rev-parse HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
        .toString()
        .trim() || 'unknown'
    );
  } catch {
    return 'unknown';
  }
};

export default defineConfig(({ command }) => {
  const base = process.env.CHECKER_BASE ?? '/';
  return {
    base,
    define: {
      __CHECKER_VERSION__: JSON.stringify(process.env.CHECKER_VERSION ?? packageJson.version),
      __CHECKER_COMMIT__: JSON.stringify(process.env.CHECKER_COMMIT ?? gitCommit()),
    },
    build: {
      target: 'es2022',
      sourcemap: false,
      assetsInlineLimit: 0,
      cssCodeSplit: false,
      modulePreload: { polyfill: false },
      rollupOptions: {
        output: {
          entryFileNames: 'app.js',
          chunkFileNames: 'chunks/[name]-[hash].js',
          assetFileNames: (asset) =>
            asset.names.some((name) => name.endsWith('.css'))
              ? 'app.css'
              : 'chunks/[name]-[hash][extname]',
        },
      },
    },
    worker: {
      format: 'es',
      rollupOptions: {
        output: {
          entryFileNames: 'chunks/[name]-[hash].js',
          chunkFileNames: 'chunks/[name]-[hash].js',
          assetFileNames: 'chunks/[name]-[hash][extname]',
        },
      },
    },
    plugins: [
      bundledPdfjsAssets(base),
      ...(command === 'serve'
        ? [
            {
              name: 'development-csp',
              // Vite injects styles and its client during development; the built page keeps the
              // strict policy from index.html.
              transformIndexHtml(html: string) {
                return html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>\n?/u, '');
              },
            } satisfies Plugin,
          ]
        : []),
    ],
    server: { host: '127.0.0.1', strictPort: true },
    preview: { host: '127.0.0.1', strictPort: true },
  };
});
