// Runs the term/pattern scan in a dedicated worker that the page terminates on timeout or cancel,
// so a pathological regular-expression input can never freeze the UI.
import { ScanTimeoutError, type ScanOptions } from '../core/env';
import type {
  ScanRequest,
  ScanResult,
  ScanWorkerRequest,
  ScanWorkerResponse,
} from '../core/scan-protocol';
import { AbortedError } from '../core/session';
import ScanWorker from '../workers/scan.worker?worker';

let nextRequestId = 1;

export function scanInWorker(request: ScanRequest, options: ScanOptions): Promise<ScanResult> {
  return new Promise<ScanResult>((resolve, reject) => {
    if (options.signal.aborted) {
      reject(new AbortedError());
      return;
    }
    const worker = new ScanWorker();
    const id = nextRequestId;
    nextRequestId += 1;
    let settled = false;
    const finish = (complete: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal.removeEventListener('abort', onAbort);
      worker.terminate();
      complete();
    };
    const timer = setTimeout(
      () => finish(() => reject(new ScanTimeoutError(null))),
      options.timeoutMs,
    );
    const onAbort = () => finish(() => reject(new AbortedError()));
    options.signal.addEventListener('abort', onAbort, { once: true });
    worker.addEventListener('message', (event: MessageEvent<ScanWorkerResponse>) => {
      const data = event.data;
      if (!data || data.id !== id) return;
      if (data.type === 'progress') options.onProgress?.(data.done, data.total);
      else if (data.type === 'done') finish(() => resolve(data.result));
      else finish(() => reject(new Error(data.message)));
    });
    worker.addEventListener('error', (event) => {
      finish(() => reject(new Error(event.message || 'The scan worker failed to start.')));
    });
    const message: ScanWorkerRequest = { type: 'run', id, request };
    worker.postMessage(message, request.rawBytes ? [request.rawBytes] : []);
  });
}
