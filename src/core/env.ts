import type { PDFWorker } from 'pdfjs-dist';
import type { ScanRequest, ScanResult } from './scan-protocol';

export interface WorkerHandle {
  worker: PDFWorker;
  terminate(): void;
}

export interface ScanOptions {
  signal: AbortSignal;
  timeoutMs: number;
  onProgress?: (done: number, total: number) => void;
}

export class ScanTimeoutError extends Error {
  constructor(public readonly partial: ScanResult | null) {
    super('scan timed out');
    this.name = 'ScanTimeoutError';
  }
}

/**
 * Everything that differs between the browser and Node.js: where pdf.js finds its assets, how the
 * pdf.js worker is created, and how the term/pattern scan is executed (dedicated Web Worker in the
 * browser, in-process in tests).
 */
export interface PdfEnvironment {
  createWorker?: () => WorkerHandle;
  standardFontDataUrl: string;
  cMapUrl: string;
  wasmUrl: string;
  useWasm: boolean;
  scan(request: ScanRequest, options: ScanOptions): Promise<ScanResult>;
  now(): number;
}
