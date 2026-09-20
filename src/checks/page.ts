// Per-page analysis: text extraction, operator-list evidence, two renders (without and with
// annotations) sampled at every text run, annotation review, and the page classification.
import { AnnotationMode, type PDFDocumentProxy, type PDFPageProxy } from 'pdfjs-dist';
import {
  boxesIntersect,
  itemDeviceBox,
  rectDeviceBox,
  unionBox,
  type DeviceBox,
} from '../core/geometry';
import { foldTerm } from '../core/normalize';
import type { TextChunk } from '../core/scan-protocol';
import { AbortedError, TimeoutError, withTimeout } from '../core/session';
import {
  CANVAS_LONG_EDGE_MAX,
  DARK_MEAN_MAX,
  MAX_SAMPLES_PER_ITEM,
  MIN_ITEM_HEIGHT_PX,
  RENDER_SCALE_MAX,
  RENDER_TIMEOUT_MS,
  UNIFORM_RANGE_MAX,
} from '../core/thresholds';
import type { CheckId, Finding } from '../core/types';
import type { OptionalContentLike } from './document';
import { walkOperatorList, type FontLike, type TextRunEvidence } from './oplist';

export type PageClass = 'text' | 'image_only' | 'image_with_invisible_text_layer' | 'empty';

/** Shape of pdf.js text items (the type is not exported from the package entry). */
interface TextItem {
  str: string;
  dir: string;
  transform: number[];
  width: number;
  height: number;
  fontName: string;
  hasEOL: boolean;
}

export interface PageAnalysis {
  pageNumber: number;
  pageClass: PageClass;
  visibleText: string;
  hiddenText: string;
  findings: Finding[];
  chunks: TextChunk[];
  renderStatus: 'complete' | 'failed' | 'incomplete';
  renderReason?: string;
  tooSmallCount: number;
  annotationCount: number;
  jsActions: string[];
}

export interface PageCheckContext {
  ocConfig: OptionalContentLike | null;
  signal: AbortSignal;
  now(): number;
  nextId(check: CheckId, type: string): string;
}

interface CanvasContextLike {
  getImageData(
    x: number,
    y: number,
    w: number,
    h: number,
  ): { data: Uint8ClampedArray; width: number; height: number };
}
interface CanvasFactoryLike {
  create(width: number, height: number): { canvas: unknown; context: CanvasContextLike };
  reset(
    canvasAndContext: { canvas: unknown; context: CanvasContextLike },
    width: number,
    height: number,
  ): void;
  destroy(canvasAndContext: { canvas: unknown; context: CanvasContextLike }): void;
}

interface SampleStats {
  min: number;
  max: number;
  mean: number;
}

interface AnnotationData {
  id?: string;
  subtype?: string;
  rect?: number[];
  quadPoints?: Float32Array | number[] | null;
  annotationFlags?: number;
  hasAppearance?: boolean;
  contentsObj?: { str?: string } | null;
  titleObj?: { str?: string } | null;
  richText?: { str?: string } | null;
  fieldValue?: unknown;
  file?: { filename?: string } | null;
  url?: string;
  overlayText?: string;
  popupRef?: string | null;
}

const ANNOTATION_HIDDEN = 2;
const ANNOTATION_NOVIEW = 32;
const COVER_SUBTYPES = new Set([
  'Square',
  'Circle',
  'Ink',
  'Highlight',
  'FreeText',
  'Stamp',
  'Polygon',
  'Line',
  'Redact',
]);

type HiddenType =
  | 'text_under_dark_cover'
  | 'text_under_annotation_cover'
  | 'invisible_text'
  | 'text_not_rendered'
  | 'text_outside_page_area'
  | 'text_with_transparency';

interface FlaggedItem {
  type: HiddenType;
  text: string;
  box: DeviceBox;
  cause?: string;
  annotation?: string;
}

const isTextItem = (item: unknown): item is TextItem =>
  typeof item === 'object' && item !== null && 'str' in item && 'transform' in item;

function sampleBox(
  context: CanvasContextLike,
  box: DeviceBox,
  width: number,
  height: number,
): SampleStats | null {
  const x0 = Math.max(0, Math.floor(box.x0) + 1);
  const y0 = Math.max(0, Math.floor(box.y0) + 1);
  const x1 = Math.min(width, Math.ceil(box.x1) - 1);
  const y1 = Math.min(height, Math.ceil(box.y1) - 1);
  const w = x1 - x0;
  const h = y1 - y0;
  if (w < 1 || h < 1) return null;
  const image = context.getImageData(x0, y0, w, h);
  const stride = Math.max(1, Math.floor(Math.sqrt((w * h) / MAX_SAMPLES_PER_ITEM)));
  let min = 255;
  let max = 0;
  let sum = 0;
  let count = 0;
  for (let y = 0; y < h; y += stride) {
    for (let x = 0; x < w; x += stride) {
      const offset = (y * w + x) * 4;
      const r = image.data[offset]!;
      const g = image.data[offset + 1]!;
      const b = image.data[offset + 2]!;
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      if (lum < min) min = lum;
      if (lum > max) max = lum;
      sum += lum;
      count += 1;
    }
  }
  if (count === 0) return null;
  return { min, max, mean: sum / count };
}

const evidenceMatches = (
  runs: TextRunEvidence[],
  predicate: (run: TextRunEvidence) => boolean,
  text: string,
): TextRunEvidence | undefined => {
  const folded = foldTerm(text);
  if (folded.length === 0) return undefined;
  return runs.find((run) => {
    if (!predicate(run)) return false;
    const runFolded = foldTerm(run.text);
    return (
      runFolded.includes(folded) ||
      (folded.length >= 3 && folded.includes(runFolded) && runFolded.length >= 3)
    );
  });
};

const FINDING_TEXT: Record<
  HiddenType,
  {
    title: string;
    detail: string;
    severity: Finding['severity'];
    confidence: Finding['confidence'];
  }
> = {
  text_under_dark_cover: {
    title: 'Text is still present under a dark cover',
    detail:
      'The text layer contains this text, but the rendered page shows only a solid dark area at its position. The cover is part of the page content; anyone can copy, search or extract the text beneath it.',
    severity: 'risk',
    confidence: 'rendered',
  },
  text_under_annotation_cover: {
    title: 'Text is covered by an annotation, not removed',
    detail:
      'The text renders normally without annotations and disappears only when annotations are drawn. The cover is an annotation that any PDF editor can delete.',
    severity: 'risk',
    confidence: 'rendered',
  },
  invisible_text: {
    title: 'Invisible text is present in the page',
    detail:
      'The text layer contains this text, but nothing is visible where it is drawn. It can be selected, searched and extracted.',
    severity: 'risk',
    confidence: 'structural',
  },
  text_not_rendered: {
    title: 'Text did not render at its position',
    detail:
      'The text layer contains this text, but the rendered region is one flat colour. This happens with clipped text, unusual fonts pdf.js could not draw, or text that matches the background. Check the page in another reader.',
    severity: 'review',
    confidence: 'rendered',
  },
  text_outside_page_area: {
    title: 'Text lies outside the visible page area',
    detail:
      'The text is positioned beyond the crop box, so readers do not display it, yet it remains part of the text layer and can be extracted.',
    severity: 'risk',
    confidence: 'structural',
  },
  text_with_transparency: {
    title: 'Text drawn with transparency',
    detail:
      'This text is drawn with reduced opacity. Confirm in a reader whether it is legible; the text layer contains it either way.',
    severity: 'review',
    confidence: 'structural',
  },
};

export async function analyzePage(
  doc: PDFDocumentProxy,
  page: PDFPageProxy,
  context: PageCheckContext,
): Promise<PageAnalysis> {
  const pageNumber = page.pageNumber;
  const findings: Finding[] = [];
  const chunks: TextChunk[] = [];
  const [vw, vh] = [page.view[2]! - page.view[0]!, page.view[3]! - page.view[1]!];
  const scale = Math.min(
    RENDER_SCALE_MAX,
    CANVAS_LONG_EDGE_MAX / Math.max(1, Math.max(Math.abs(vw), Math.abs(vh))),
  );
  const viewport = page.getViewport({ scale });
  const width = Math.max(1, Math.ceil(viewport.width));
  const height = Math.max(1, Math.ceil(viewport.height));

  context.signal.throwIfAborted();
  const textContent = await page.getTextContent();
  const items = textContent.items.filter(isTextItem);
  const styles = textContent.styles as Record<
    string,
    { ascent?: number; descent?: number; vertical?: boolean }
  >;
  const operatorList = await page.getOperatorList({ annotationMode: AnnotationMode.DISABLE });
  const fontLookup = (name: string): FontLike | undefined => {
    try {
      return page.commonObjs.has(name) ? (page.commonObjs.get(name) as FontLike) : undefined;
    } catch {
      return undefined;
    }
  };
  const evidence = walkOperatorList(operatorList.fnArray, operatorList.argsArray, {
    ocConfig: context.ocConfig,
    viewBox: page.view,
    fontLookup,
  });
  const annotations = ((await page.getAnnotations({ intent: 'any' })) as AnnotationData[]).filter(
    (annotation) => annotation.subtype !== 'Popup',
  );
  const jsActions: string[] = [];
  const pageActions = await page.getJSActions();
  if (pageActions) {
    for (const [key, value] of pageActions as Map<string, unknown>) {
      const code = Array.isArray(value) ? value.join('\n') : String(value ?? '');
      if (code) jsActions.push(`page ${pageNumber} ${key}: ${code}`);
    }
  }

  // Item geometry and the text that reaches a reader.
  const boxes = items.map((item) => ({
    item,
    box: itemDeviceBox(item, styles[item.fontName], viewport.transform, scale),
  }));
  const pageText = items.map((item) => item.str + (item.hasEOL ? '\n' : ' ')).join('');

  // Render twice: without annotations (page content only) and with annotations.
  let renderStatus: PageAnalysis['renderStatus'] = 'complete';
  let renderReason: string | undefined;
  let baseStats: (SampleStats | null)[] = [];
  let fullStats: (SampleStats | null)[] = [];
  const factory = doc.canvasFactory as unknown as CanvasFactoryLike;
  const target = factory.create(width, height);
  try {
    const renderOnce = async (annotationMode: number) => {
      const task = page.render({
        canvas: target.canvas as HTMLCanvasElement,
        viewport,
        annotationMode,
      });
      await withTimeout(task.promise, RENDER_TIMEOUT_MS, () => task.cancel(), context.signal);
    };
    await renderOnce(AnnotationMode.DISABLE);
    baseStats = boxes.map(({ box }) => sampleBox(target.context, box, width, height));
    if (annotations.length > 0) {
      factory.reset(target, width, height);
      await renderOnce(AnnotationMode.ENABLE);
      fullStats = boxes.map(({ box }) => sampleBox(target.context, box, width, height));
    } else {
      fullStats = baseStats;
    }
  } catch (error) {
    if (error instanceof AbortedError || context.signal.aborted) throw new AbortedError();
    renderStatus = error instanceof TimeoutError ? 'incomplete' : 'failed';
    renderReason =
      error instanceof TimeoutError
        ? 'render_timeout'
        : `render_error: ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    factory.destroy(target);
  }

  const annotationBoxes = annotations
    .filter((annotation) => Array.isArray(annotation.rect) && annotation.rect.length === 4)
    .map((annotation) => ({
      annotation,
      box: rectDeviceBox(annotation.rect!, viewport.transform),
    }));

  // Classify each text run. Structural evidence (rendering mode 3, hidden layer) is decisive on
  // its own; everything else needs the rendered samples.
  const flagged: FlaggedItem[] = [];
  const hiddenTexts: string[] = [];
  let tooSmallCount = 0;
  boxes.forEach(({ item, box }, index) => {
    if (!item.str.trim()) return;
    const outside = box.x1 <= 0 || box.y1 <= 0 || box.x0 >= width || box.y0 >= height;
    if (outside) {
      flagged.push({ type: 'text_outside_page_area', text: item.str, box });
      hiddenTexts.push(item.str);
      return;
    }
    const invisible = evidenceMatches(evidence.runs, (run) => run.invisibleMode, item.str);
    const layered = evidenceMatches(evidence.runs, (run) => run.hiddenLayer !== null, item.str);
    if (invisible || layered) {
      const cause = invisible
        ? 'drawn in rendering mode 3 (invisible text, typical of OCR layers)'
        : `drawn inside the hidden layer "${layered!.hiddenLayer}"`;
      flagged.push({ type: 'invisible_text', text: item.str, box, cause });
      hiddenTexts.push(item.str);
      return;
    }
    if (box.heightPx < MIN_ITEM_HEIGHT_PX) {
      tooSmallCount += 1;
      return;
    }
    if (renderStatus !== 'complete') return;
    const base = baseStats[index] ?? null;
    const full = fullStats[index] ?? null;
    if (!base) return;
    const baseUniform = base.max - base.min <= UNIFORM_RANGE_MAX;
    if (baseUniform && base.mean <= DARK_MEAN_MAX) {
      flagged.push({ type: 'text_under_dark_cover', text: item.str, box });
      hiddenTexts.push(item.str);
      return;
    }
    if (baseUniform) {
      const light = evidenceMatches(evidence.runs, (run) => run.lightFill, item.str);
      const cause = light ? 'drawn in a colour that matches the background' : undefined;
      flagged.push({
        type: cause ? 'invisible_text' : 'text_not_rendered',
        text: item.str,
        box,
        ...(cause ? { cause } : {}),
      });
      hiddenTexts.push(item.str);
      return;
    }
    if (full && full.max - full.min <= UNIFORM_RANGE_MAX) {
      const cover = annotationBoxes.find((entry) => boxesIntersect(entry.box, box));
      const label = cover?.annotation.subtype ?? 'annotation';
      flagged.push({ type: 'text_under_annotation_cover', text: item.str, box, annotation: label });
      hiddenTexts.push(item.str);
      return;
    }
    const transparent = evidenceMatches(evidence.runs, (run) => run.transparent, item.str);
    if (transparent) flagged.push({ type: 'text_with_transparency', text: item.str, box });
  });

  // Text the content stream draws outside the view box never reaches getTextContent(), so it is
  // taken from the operator list instead.
  const userToDevice = (rect: [number, number, number, number]): DeviceBox =>
    rectDeviceBox(rect, viewport.transform);
  for (const run of evidence.runs) {
    if (!run.outsideText.trim()) continue;
    const already = hiddenTexts.some((text) => foldTerm(text) === foldTerm(run.outsideText));
    if (already) continue;
    const box = run.userBox
      ? userToDevice(run.userBox)
      : { x0: width, y0: height, x1: width + 1, y1: height + 1, heightPx: 0, angleDeg: 0 };
    flagged.push({ type: 'text_outside_page_area', text: run.outsideText, box });
    hiddenTexts.push(run.outsideText);
  }

  // Merge adjacent runs of the same type into one finding per line.
  const groups: FlaggedItem[] = [];
  const sorted = [...flagged].sort(
    (a, b) => a.type.localeCompare(b.type) || a.box.y0 - b.box.y0 || a.box.x0 - b.box.x0,
  );
  for (const entry of sorted) {
    const last = groups.at(-1);
    if (
      last &&
      last.type === entry.type &&
      last.annotation === entry.annotation &&
      Math.abs((last.box.y0 + last.box.y1) / 2 - (entry.box.y0 + entry.box.y1) / 2) <
        Math.max(last.box.heightPx, entry.box.heightPx) * 0.6 &&
      entry.box.x0 - last.box.x1 < Math.max(last.box.heightPx, entry.box.heightPx) * 3
    ) {
      last.text = `${last.text} ${entry.text}`.replace(/\s+/gu, ' ');
      last.box = unionBox(last.box, entry.box);
      continue;
    }
    groups.push({ ...entry });
  }
  const toPdfRect = (box: DeviceBox): [number, number, number, number] => {
    const a = viewport.convertToPdfPoint(box.x0, box.y0) as [number, number];
    const b = viewport.convertToPdfPoint(box.x1, box.y1) as [number, number];
    return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
  };
  for (const group of groups) {
    const text = FINDING_TEXT[group.type];
    const detailParts = [text.detail];
    if (group.cause) detailParts.push(`Evidence: ${group.cause}.`);
    if (group.annotation && group.type === 'text_under_annotation_cover')
      detailParts.push(`Covering annotation type: ${group.annotation}.`);
    findings.push({
      id: context.nextId('hidden_text', group.type),
      check: 'hidden_text',
      type: group.type,
      severity: text.severity,
      confidence: text.confidence,
      title: text.title,
      detail: detailParts.join(' '),
      page: pageNumber,
      bbox: toPdfRect(group.box),
      excerpt: group.text.length > 200 ? `${group.text.slice(0, 200)}…` : group.text,
    });
  }
  if (tooSmallCount > 0) {
    findings.push({
      id: context.nextId('hidden_text', 'text_too_small_to_verify'),
      check: 'hidden_text',
      type: 'text_too_small_to_verify',
      severity: 'review',
      confidence: 'rendered',
      title: `${tooSmallCount} text run(s) too small to verify visually`,
      detail: `Text runs under ${MIN_ITEM_HEIGHT_PX} device pixels tall were not sampled. Zoom into the page in a reader to confirm they are visible.`,
      page: pageNumber,
    });
  }

  // Annotations.
  for (const { annotation, box } of annotationBoxes) {
    const subtype = annotation.subtype ?? 'Unknown';
    const flags = annotation.annotationFlags ?? 0;
    const rect = toPdfRect(box);
    const coveredText = boxes
      .filter((entry) => entry.item.str.trim() && boxesIntersect(entry.box, box))
      .map((entry) => entry.item.str)
      .join(' ')
      .replace(/\s+/gu, ' ');
    if (subtype === 'Redact') {
      findings.push({
        id: context.nextId('annotations', 'unapplied_redaction'),
        check: 'annotations',
        type: 'unapplied_redaction',
        severity: 'risk',
        confidence: 'structural',
        title: 'Redaction marked but not applied',
        detail:
          'A Redact annotation marks an area for removal, but the removal was never applied. The text underneath is intact and the mark can be deleted by any editor.',
        page: pageNumber,
        bbox: rect,
        ...(coveredText ? { excerpt: coveredText.slice(0, 200) } : {}),
      });
    } else if (subtype === 'FileAttachment') {
      const name = annotation.file?.filename ?? 'attachment';
      findings.push({
        id: context.nextId('annotations', 'embedded_file'),
        check: 'annotations',
        type: 'embedded_file',
        severity: 'risk',
        confidence: 'structural',
        title: `File attachment annotation "${name}"`,
        detail: 'The page carries an attached file. Its contents were not searched.',
        page: pageNumber,
        bbox: rect,
      });
      chunks.push({
        source: 'attachment',
        text: name,
        visibility: 'not_displayed',
        page: pageNumber,
        label: `attachment ${name}`,
      });
    } else if (
      COVER_SUBTYPES.has(subtype) &&
      coveredText &&
      !groups.some(
        (group) => group.type === 'text_under_annotation_cover' && boxesIntersect(group.box, box),
      )
    ) {
      findings.push({
        id: context.nextId('annotations', 'annotation_over_text'),
        check: 'annotations',
        type: 'annotation_over_text',
        severity: 'info',
        confidence: 'structural',
        title: `${subtype} annotation overlaps text that is still visible`,
        detail:
          'The annotation does not hide the text beneath it in the rendered page. Listed so you can confirm it is intentional.',
        page: pageNumber,
        bbox: rect,
        excerpt: coveredText.slice(0, 160),
      });
    }
    const comment = [
      annotation.titleObj?.str,
      annotation.contentsObj?.str,
      annotation.richText?.str,
    ]
      .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
      .join(' — ');
    if (comment && subtype !== 'Widget' && subtype !== 'Link') {
      findings.push({
        id: context.nextId('annotations', 'annotation_text'),
        check: 'annotations',
        type: 'annotation_text',
        severity: 'review',
        confidence: 'structural',
        title: `${subtype} annotation carries text`,
        detail:
          'Comment authors and contents are stored with the annotation and survive page redaction.',
        page: pageNumber,
        bbox: rect,
        excerpt: comment.slice(0, 160),
      });
      chunks.push({
        source: 'annotation',
        text: comment,
        visibility: 'not_displayed',
        page: pageNumber,
        label: `${subtype} annotation`,
      });
    }
    if (flags & (ANNOTATION_HIDDEN | ANNOTATION_NOVIEW)) {
      findings.push({
        id: context.nextId('annotations', 'hidden_annotation'),
        check: 'annotations',
        type: 'hidden_annotation',
        severity: 'review',
        confidence: 'structural',
        title: `Hidden ${subtype} annotation`,
        detail:
          'The annotation is flagged Hidden or NoView, so readers do not draw it, but it stays in the file.',
        page: pageNumber,
        bbox: rect,
      });
    }
  }

  // Page classification.
  const hasText =
    evidence.visibleChars + evidence.invisibleChars > 0 || items.some((item) => item.str.trim());
  let pageClass: PageClass = 'text';
  if (!hasText && evidence.imageCount > 0) pageClass = 'image_only';
  else if (!hasText) pageClass = 'empty';
  else if (evidence.imageCount > 0 && evidence.visibleChars === 0 && evidence.invisibleChars > 0)
    pageClass = 'image_with_invisible_text_layer';
  if (pageClass === 'image_only') {
    findings.push({
      id: context.nextId('text_layer', 'image_only_page'),
      check: 'text_layer',
      type: 'image_only_page',
      severity: 'info',
      confidence: 'structural',
      title: 'Page has no text layer',
      detail:
        'The page is an image. Its pixels were not read (no OCR), so any visible content on it was not checked.',
      page: pageNumber,
    });
  } else if (
    pageClass === 'image_with_invisible_text_layer' &&
    !groups.some((group) => group.type === 'invisible_text')
  ) {
    findings.push({
      id: context.nextId('text_layer', 'invisible_text_layer'),
      check: 'text_layer',
      type: 'invisible_text_layer',
      severity: 'risk',
      confidence: 'structural',
      title: 'Invisible text layer over a page image',
      detail:
        'The page is an image with an invisible text layer (typical of OCR). Covering the image does not remove this text.',
      page: pageNumber,
    });
  }

  const hiddenText = hiddenTexts.join('\n');
  const hiddenFolded = new Set(hiddenTexts.map((text) => text.trim()));
  const visibleText = items
    .filter((item) => item.str.trim() && !hiddenFolded.has(item.str.trim()))
    .map((item) => item.str + (item.hasEOL ? '\n' : ' '))
    .join('');
  if (visibleText.trim())
    chunks.push({
      source: 'page_text',
      text: visibleText,
      visibility: 'visible',
      page: pageNumber,
    });
  if (hiddenText.trim())
    chunks.push({
      source: 'page_text',
      text: hiddenText,
      visibility: 'hidden',
      page: pageNumber,
      label: 'hidden text',
    });
  void pageText;
  page.cleanup();
  return {
    pageNumber,
    pageClass,
    visibleText,
    hiddenText,
    findings,
    chunks,
    renderStatus,
    ...(renderReason ? { renderReason } : {}),
    tooSmallCount,
    annotationCount: annotations.length,
    jsActions,
  };
}
