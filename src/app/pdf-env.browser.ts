// Browser environment: pdf.js runs in its own module worker bundled with the app, all assets are
// same-origin static files under the deployment base, and the scan runs in a terminable worker.
import { PDFWorker } from 'pdfjs-dist';
import PdfjsWorker from 'pdfjs-dist/build/pdf.worker.mjs?worker';
import type { PdfEnvironment } from '../core/env';
import { scanInWorker } from './scan-client';

const assetDirectory = (name: string): string =>
  new URL(`${import.meta.env.BASE_URL}pdfjs/${name}/`, document.baseURI).href;

export function createBrowserEnvironment(): PdfEnvironment {
  return {
    createWorker: () => {
      const port = new PdfjsWorker();
      const worker = PDFWorker.create({ port });
      return {
        worker,
        terminate: () => {
          worker.destroy();
          port.terminate();
        },
      };
    },
    standardFontDataUrl: assetDirectory('standard_fonts'),
    cMapUrl: assetDirectory('cmaps'),
    wasmUrl: assetDirectory('wasm'),
    // No WebAssembly: the JavaScript fallback decoders for JBIG2 and JPEG 2000 ship with the app.
    useWasm: false,
    scan: scanInWorker,
    now: () => performance.now(),
  };
}
