import {
  getDocument,
  InvalidPDFException,
  PasswordException,
  PasswordResponses,
  VerbosityLevel,
  type PDFDocumentProxy,
} from 'pdfjs-dist';
import type { PdfEnvironment } from './env';

export interface OpenOptions {
  signal: AbortSignal;
  password?: string;
  /** false for earlier revisions: report what can be read instead of failing the whole prefix. */
  stopAtErrors?: boolean;
}

export interface OpenedPdf {
  doc: PDFDocumentProxy;
  close(): Promise<void>;
}

export class PasswordRequiredError extends Error {
  constructor(public readonly incorrect: boolean) {
    super(incorrect ? 'incorrect password' : 'password required');
    this.name = 'PasswordRequiredError';
  }
}

export class PdfParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PdfParseError';
  }
}

export class AbortedError extends Error {
  constructor() {
    super('analysis cancelled');
    this.name = 'AbortedError';
  }
}

/**
 * Opens a PDF from bytes. The bytes are copied because pdf.js transfers the buffer to its worker;
 * the caller keeps the original for hashing and byte-level searches.
 */
export async function openPdf(
  bytes: Uint8Array,
  env: PdfEnvironment,
  { signal, password, stopAtErrors = true }: OpenOptions,
): Promise<OpenedPdf> {
  if (signal.aborted) throw new AbortedError();
  const handle = env.createWorker?.();
  const task = getDocument({
    data: bytes.slice(),
    ...(handle ? { worker: handle.worker } : {}),
    ...(password !== undefined ? { password } : {}),
    stopAtErrors,
    verbosity: VerbosityLevel.WARNINGS,
    standardFontDataUrl: env.standardFontDataUrl,
    cMapUrl: env.cMapUrl,
    cMapPacked: true,
    wasmUrl: env.wasmUrl,
    useWasm: env.useWasm,
    disableFontFace: true,
    useSystemFonts: false,
    maxImageSize: 32_000_000,
    enableXfa: false,
    disableAutoFetch: true,
    disableStream: true,
  });
  const abort = () => {
    void task.destroy();
  };
  signal.addEventListener('abort', abort, { once: true });
  const cleanup = async () => {
    signal.removeEventListener('abort', abort);
    await task.destroy().catch(() => undefined);
    handle?.terminate();
  };
  try {
    const doc = await task.promise;
    return { doc, close: cleanup };
  } catch (error) {
    await cleanup();
    if (signal.aborted) throw new AbortedError();
    if (error instanceof PasswordException) {
      throw new PasswordRequiredError(error.code === PasswordResponses.INCORRECT_PASSWORD);
    }
    if (error instanceof InvalidPDFException) throw new PdfParseError(error.message);
    throw new PdfParseError(error instanceof Error ? error.message : String(error));
  }
}

/** Resolves with the promise, or rejects after the timeout after running `onTimeout`. */
export function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  onTimeout: () => void,
  signal?: AbortSignal,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      onTimeout();
      reject(new TimeoutError());
    }, timeoutMs);
    const onAbort = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      onTimeout();
      reject(new AbortedError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

export class TimeoutError extends Error {
  constructor() {
    super('timed out');
    this.name = 'TimeoutError';
  }
}
