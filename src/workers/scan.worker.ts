// Dedicated worker for term and pattern matching. The main thread terminates it on timeout, so
// a pathological input can never freeze the page.
import { runScan } from '../core/search-core';
import type { ScanWorkerRequest, ScanWorkerResponse } from '../core/scan-protocol';

const post = (message: ScanWorkerResponse) => self.postMessage(message);

self.addEventListener('message', (event: MessageEvent<ScanWorkerRequest>) => {
  const { data } = event;
  if (!data || data.type !== 'run') return;
  try {
    const result = runScan(
      data.request,
      (done, total) => post({ type: 'progress', id: data.id, done, total }),
      () => performance.now(),
    );
    post({ type: 'done', id: data.id, result });
  } catch (error) {
    post({
      type: 'error',
      id: data.id,
      message: error instanceof Error ? error.message : String(error),
    });
  }
});
