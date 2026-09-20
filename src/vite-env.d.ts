/// <reference types="vite/client" />

declare const __CHECKER_VERSION__: string;
declare const __CHECKER_COMMIT__: string;

declare module 'pdfjs-dist/build/pdf.worker.mjs?worker' {
  const WorkerConstructor: new () => Worker;
  export default WorkerConstructor;
}
