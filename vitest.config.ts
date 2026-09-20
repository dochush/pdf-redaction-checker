import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    // Node.js needs the legacy build: it polyfills DOMMatrix/Path2D from @napi-rs/canvas and
    // loads the worker in-process. The browser bundle uses the modern build (see vite.config.ts).
    alias: [{ find: /^pdfjs-dist$/u, replacement: 'pdfjs-dist/legacy/build/pdf.mjs' }],
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    pool: 'forks',
    testTimeout: 90_000,
    hookTimeout: 90_000,
  },
});
