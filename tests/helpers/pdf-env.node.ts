// Node.js environment for the analysis: pdf.js legacy build with @napi-rs/canvas, assets read from
// the locked npm package, and the term/pattern scan executed in-process.
import { createRequire } from 'node:module';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { PdfEnvironment } from '../../src/core/env';
import { runScan } from '../../src/core/search-core';

const pdfjsRoot = path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));

export function createNodeEnvironment(): PdfEnvironment {
  return {
    standardFontDataUrl: `${path.join(pdfjsRoot, 'standard_fonts')}/`,
    cMapUrl: `${path.join(pdfjsRoot, 'cmaps')}/`,
    wasmUrl: `${path.join(pdfjsRoot, 'wasm')}/`,
    useWasm: false,
    scan: (request, options) =>
      new Promise((resolve, reject) => {
        if (options.signal.aborted) {
          reject(new Error('aborted'));
          return;
        }
        // The in-process scan cannot be interrupted; tests keep inputs small enough for that.
        try {
          resolve(runScan(request, options.onProgress, () => performance.now()));
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      }),
    now: () => performance.now(),
  };
}
