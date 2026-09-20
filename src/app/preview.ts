// Lazily renders the page a finding sits on and highlights its rectangle. The document is opened
// again on first use and closed when the results are discarded.
import { AnnotationMode, type PDFPageProxy } from 'pdfjs-dist';
import type { PdfEnvironment } from '../core/env';
import { applyToPoint } from '../core/geometry';
import { openPdf, type OpenedPdf } from '../core/session';
import type { Finding } from '../core/types';

type Viewport = ReturnType<PDFPageProxy['getViewport']>;

interface RenderedPage {
  canvas: HTMLCanvasElement;
  viewport: Viewport;
}

export class PreviewRenderer {
  private opened: Promise<OpenedPdf> | null = null;
  private readonly pages = new Map<number, Promise<RenderedPage>>();

  constructor(
    private readonly bytes: Uint8Array,
    private readonly env: PdfEnvironment,
    private readonly password: string | undefined,
    private readonly maxWidth = 440,
  ) {}

  private open(): Promise<OpenedPdf> {
    this.opened ??= openPdf(this.bytes, this.env, {
      signal: new AbortController().signal,
      ...(this.password !== undefined ? { password: this.password } : {}),
    });
    return this.opened;
  }

  private renderPage(pageNumber: number): Promise<RenderedPage> {
    let pending = this.pages.get(pageNumber);
    if (!pending) {
      pending = (async () => {
        const { doc } = await this.open();
        const page = await doc.getPage(pageNumber);
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: Math.min(2, this.maxWidth / base.width) });
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        await page.render({ canvas, viewport, annotationMode: AnnotationMode.ENABLE }).promise;
        page.cleanup();
        return { canvas, viewport };
      })();
      this.pages.set(pageNumber, pending);
    }
    return pending;
  }

  async render(finding: Finding): Promise<HTMLCanvasElement> {
    if (finding.page === undefined) throw new Error('finding has no page');
    const { canvas: source, viewport } = await this.renderPage(finding.page);
    const canvas = document.createElement('canvas');
    canvas.width = source.width;
    canvas.height = source.height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('canvas is not available');
    context.drawImage(source, 0, 0);
    if (finding.bbox) {
      const [ax, ay] = applyToPoint(viewport.transform, finding.bbox[0], finding.bbox[1]);
      const [bx, by] = applyToPoint(viewport.transform, finding.bbox[2], finding.bbox[3]);
      const left = Math.min(ax, bx) - 3;
      const top = Math.min(ay, by) - 3;
      const width = Math.abs(bx - ax) + 6;
      const height = Math.abs(by - ay) + 6;
      context.fillStyle = 'rgba(164, 14, 38, 0.22)';
      context.fillRect(left, top, width, height);
      context.strokeStyle = '#a40e26';
      context.lineWidth = 2;
      context.strokeRect(left, top, width, height);
    }
    return canvas;
  }

  destroy(): void {
    const opened = this.opened;
    this.opened = null;
    this.pages.clear();
    if (opened) opened.then((document) => document.close()).catch(() => undefined);
  }
}
