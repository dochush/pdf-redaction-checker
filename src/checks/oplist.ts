// Walks a page's operator list (pdf.js's parsed content stream) and records, for every text run,
// the evidence the renderer cannot give us: rendering mode, enclosing hidden layer, fill colour,
// transparency and the user-space position of each glyph. Positions matter because pdf.js drops
// glyphs outside the page's view box from getTextContent(), so text hidden beyond the crop box is
// only visible here.
import { OPS } from 'pdfjs-dist';
import { LIGHT_FILL_MIN } from '../core/thresholds';
import type { OptionalContentLike } from './document';

export interface FontLike {
  fontMatrix?: number[] | null;
  vertical?: boolean;
}

export interface TextRunEvidence {
  text: string;
  invisibleMode: boolean;
  hiddenLayer: string | null;
  lightFill: boolean;
  transparent: boolean;
  /** Text of the glyphs that pdf.js excludes from the text layer (outside the view box). */
  outsideText: string;
  /** User-space bounding box [x0, y0, x1, y1] of the run, when the position was tracked. */
  userBox: [number, number, number, number] | null;
}

export interface OperatorEvidence {
  runs: TextRunEvidence[];
  visibleChars: number;
  invisibleChars: number;
  imageCount: number;
}

export interface WalkOptions {
  ocConfig: OptionalContentLike | null;
  /** page.view: the box readers display. */
  viewBox: ArrayLike<number>;
  fontLookup: (loadedName: string) => FontLike | undefined;
}

type Matrix = [number, number, number, number, number, number];

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** pdf.js Util.transform: applying the result equals applying m2 and then m1. */
const transform = (m1: Matrix, m2: Matrix): Matrix => [
  m1[0] * m2[0] + m1[2] * m2[1],
  m1[1] * m2[0] + m1[3] * m2[1],
  m1[0] * m2[2] + m1[2] * m2[3],
  m1[1] * m2[2] + m1[3] * m2[3],
  m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
  m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
];

const translate = (m: Matrix, x: number, y: number): Matrix => [
  m[0],
  m[1],
  m[2],
  m[3],
  m[0] * x + m[2] * y + m[4],
  m[1] * x + m[3] * y + m[5],
];

const isMatrix = (value: unknown): value is Matrix =>
  Array.isArray(value) && value.length === 6 && value.every((entry) => typeof entry === 'number');

export const luminanceOfHex = (hex: string): number | null => {
  const match = /^#?([0-9a-f]{6})$/iu.exec(hex.trim());
  if (!match) return null;
  const value = parseInt(match[1]!, 16);
  const r = (value >> 16) & 0xff;
  const g = (value >> 8) & 0xff;
  const b = value & 0xff;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

interface GlyphLike {
  unicode?: string;
  isSpace?: boolean;
  width?: number;
  vmetric?: number[] | null;
}

interface GraphicsState {
  ctm: Matrix;
  fillLum: number | null;
  renderMode: number;
  alpha: number;
}

interface TextState {
  matrix: Matrix;
  lineMatrix: Matrix;
  fontSize: number;
  fontMatrix0: number;
  vertical: boolean;
  charSpacing: number;
  wordSpacing: number;
  hScale: number;
  rise: number;
  leading: number;
}

export function walkOperatorList(
  fnArray: ArrayLike<number>,
  argsArray: ArrayLike<unknown>,
  options: WalkOptions,
): OperatorEvidence {
  const evidence: OperatorEvidence = {
    runs: [],
    visibleChars: 0,
    invisibleChars: 0,
    imageCount: 0,
  };
  const stack: GraphicsState[] = [];
  let state: GraphicsState = { ctm: IDENTITY, fillLum: 0, renderMode: 0, alpha: 1 };
  const text: TextState = {
    matrix: IDENTITY,
    lineMatrix: IDENTITY,
    fontSize: 0,
    fontMatrix0: 0.001,
    vertical: false,
    charSpacing: 0,
    wordSpacing: 0,
    hScale: 1,
    rise: 0,
    leading: 0,
  };
  const markedContent: (string | null)[] = []; // hidden layer name per nesting level, null when visible
  const view = options.viewBox;
  const [vx0, vy0, vx1, vy1] = [view[0] ?? 0, view[1] ?? 0, view[2] ?? 0, view[3] ?? 0];
  const imageOps = new Set([
    OPS.paintImageMaskXObject,
    OPS.paintImageMaskXObjectGroup,
    OPS.paintImageXObject,
    OPS.paintInlineImageXObject,
    OPS.paintInlineImageXObjectGroup,
    OPS.paintImageXObjectRepeat,
    OPS.paintImageMaskXObjectRepeat,
  ]);
  const number = (value: unknown, fallback: number) =>
    typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  const moveText = (x: number, y: number) => {
    text.lineMatrix = translate(text.lineMatrix, x, y);
    text.matrix = text.lineMatrix;
  };
  const nextLine = () => moveText(0, -text.leading);

  const showText = (glyphs: unknown[]) => {
    let runText = '';
    let outsideText = '';
    let box: [number, number, number, number] | null = null;
    const hiddenLayer = markedContent.find((entry) => entry !== null) ?? null;
    const invisibleMode = state.renderMode === 3 || state.renderMode === 7;
    const lightFill = state.fillLum !== null && state.fillLum >= LIGHT_FILL_MIN;
    const fontSize = text.fontSize;
    const scale = text.fontMatrix0 * fontSize;
    const extend = (x: number, y: number) => {
      box = box
        ? [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x), Math.max(box[3], y)]
        : [x, y, x, y];
    };
    for (const glyph of glyphs) {
      if (typeof glyph === 'number') {
        // TJ adjustment, in thousandths of text space.
        const shift = (-glyph / 1000) * fontSize;
        if (text.vertical) text.matrix = translate(text.matrix, 0, shift);
        else text.matrix = translate(text.matrix, shift * text.hScale, 0);
        continue;
      }
      if (typeof glyph !== 'object' || glyph === null) continue;
      const g = glyph as GlyphLike;
      const char = g.isSpace ? ' ' : (g.unicode ?? '');
      const width = number(g.width, 0);
      const glyphWidth = text.vertical ? (g.vmetric ? number(g.vmetric[0], 0) : -width) : width;
      const scaledDim = glyphWidth * scale;
      // Same test pdf.js applies before adding a glyph to the text layer.
      const tsm: Matrix = [fontSize * text.hScale, 0, 0, fontSize, 0, text.rise];
      const current = transform(state.ctm, transform(text.matrix, tsm));
      const posX = current[4];
      const posY = current[5];
      const outside = text.vertical
        ? posX < vx0 || posX > vx1 || posY + scaledDim < vy0 || posY > vy1
        : posX + scaledDim < vx0 || posX > vx1 || posY < vy0 || posY > vy1;
      const height =
        (Math.abs(fontSize) * Math.hypot(current[2], current[3])) /
        Math.max(Math.abs(fontSize), 1e-9);
      extend(posX, posY - 0.25 * height);
      extend(
        posX +
          (text.vertical ? 0 : scaledDim * text.hScale * Math.hypot(state.ctm[0], state.ctm[1])),
        posY + 0.8 * height,
      );
      runText += char;
      if (outside) outsideText += char;
      let spacing = text.charSpacing + (g.isSpace ? text.wordSpacing : 0);
      if (text.vertical) {
        text.matrix = translate(text.matrix, 0, scaledDim + spacing);
      } else {
        spacing *= text.hScale;
        text.matrix = translate(text.matrix, scaledDim * text.hScale + spacing, 0);
      }
    }
    if (!runText.trim()) return;
    const run: TextRunEvidence = {
      text: runText,
      invisibleMode,
      hiddenLayer,
      lightFill,
      transparent: state.alpha < 0.999,
      outsideText: outsideText.trim() ? outsideText : '',
      userBox: box,
    };
    evidence.runs.push(run);
    const chars = runText.replace(/\s/gu, '').length;
    const outsideChars = outsideText.replace(/\s/gu, '').length;
    if (invisibleMode || hiddenLayer || lightFill) evidence.invisibleChars += chars;
    else {
      evidence.invisibleChars += outsideChars;
      evidence.visibleChars += chars - outsideChars;
    }
  };

  for (let index = 0; index < fnArray.length; index += 1) {
    const fn = fnArray[index]!;
    const args = (argsArray[index] as unknown[] | null) ?? [];
    switch (fn) {
      case OPS.save:
        stack.push({ ...state });
        break;
      case OPS.restore:
        state = stack.pop() ?? state;
        break;
      case OPS.transform:
        if (isMatrix(args)) state.ctm = transform(state.ctm, args);
        break;
      case OPS.paintFormXObjectBegin: {
        stack.push({ ...state });
        const matrix = args[0];
        if (isMatrix(matrix)) state.ctm = transform(state.ctm, matrix);
        break;
      }
      case OPS.paintFormXObjectEnd:
        state = stack.pop() ?? state;
        break;
      case OPS.setFillRGBColor:
        state.fillLum = typeof args[0] === 'string' ? luminanceOfHex(args[0]) : null;
        break;
      case OPS.setFillColorN:
      case OPS.setFillColor:
        state.fillLum = null;
        break;
      case OPS.setTextRenderingMode:
        state.renderMode = number(args[0], 0);
        break;
      case OPS.setGState: {
        const pairs = Array.isArray(args[0]) ? (args[0] as unknown[]) : [];
        for (const pair of pairs) {
          if (Array.isArray(pair) && pair[0] === 'ca' && typeof pair[1] === 'number')
            state.alpha = pair[1];
        }
        break;
      }
      case OPS.beginText:
        text.matrix = IDENTITY;
        text.lineMatrix = IDENTITY;
        break;
      case OPS.setTextMatrix:
        if (isMatrix(args)) {
          text.matrix = args;
          text.lineMatrix = args;
        }
        break;
      case OPS.moveText:
        moveText(number(args[0], 0), number(args[1], 0));
        break;
      case OPS.setLeadingMoveText:
        text.leading = -number(args[1], 0);
        moveText(number(args[0], 0), number(args[1], 0));
        break;
      case OPS.setLeading:
        text.leading = number(args[0], 0);
        break;
      case OPS.nextLine:
        nextLine();
        break;
      case OPS.setFont: {
        const [name, size] = args as [unknown, unknown];
        text.fontSize = number(size, 0);
        const font = typeof name === 'string' ? options.fontLookup(name) : undefined;
        text.fontMatrix0 = number(font?.fontMatrix?.[0], 0.001);
        text.vertical = Boolean(font?.vertical);
        break;
      }
      case OPS.setCharSpacing:
        text.charSpacing = number(args[0], 0);
        break;
      case OPS.setWordSpacing:
        text.wordSpacing = number(args[0], 0);
        break;
      case OPS.setHScale:
        text.hScale = number(args[0], 100) / 100;
        break;
      case OPS.setTextRise:
        text.rise = number(args[0], 0);
        break;
      case OPS.beginMarkedContent:
        markedContent.push(null);
        break;
      case OPS.beginMarkedContentProps: {
        const [tag, props] = args as [unknown, unknown];
        let hidden: string | null = null;
        if (tag === 'OC' && props && typeof props === 'object' && options.ocConfig) {
          const group = props as { type?: string; id?: string };
          if (!isGroupVisible(options.ocConfig, group)) {
            const name = group.id ? options.ocConfig.getGroup(group.id)?.name : null;
            hidden = name || group.id || 'optional content';
          }
        }
        markedContent.push(hidden);
        break;
      }
      case OPS.endMarkedContent:
        markedContent.pop();
        break;
      case OPS.showText:
        if (Array.isArray(args[0])) showText(args[0] as unknown[]);
        break;
      case OPS.nextLineShowText:
        nextLine();
        if (Array.isArray(args[0])) showText(args[0] as unknown[]);
        break;
      case OPS.nextLineSetSpacingShowText:
        text.wordSpacing = number(args[0], text.wordSpacing);
        text.charSpacing = number(args[1], text.charSpacing);
        nextLine();
        if (Array.isArray(args[2])) showText(args[2] as unknown[]);
        break;
      default:
        if (imageOps.has(fn)) evidence.imageCount += 1;
    }
  }
  return evidence;
}

/** Visibility of an optional content group; a failing lookup counts as visible (no evidence). */
function isGroupVisible(
  ocConfig: OptionalContentLike,
  group: { type?: string; id?: string },
): boolean {
  try {
    return ocConfig.isVisible(group);
  } catch {
    return true;
  }
}
