// Geometry helpers for mapping pdf.js text items and annotation rectangles into canvas pixels.

/** PDF transformation matrix [a, b, c, d, e, f]. */
export type Matrix = [number, number, number, number, number, number];

export interface DeviceBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** Glyph height in device pixels (font size after all transforms). */
  heightPx: number;
  /** Rotation of the text baseline in degrees; 0 for upright text on an unrotated page. */
  angleDeg: number;
}

/** Same semantics as pdf.js `Util.transform(m1, m2)`. */
export function multiply(m1: ArrayLike<number>, m2: ArrayLike<number>): Matrix {
  return [
    m1[0]! * m2[0]! + m1[2]! * m2[1]!,
    m1[1]! * m2[0]! + m1[3]! * m2[1]!,
    m1[0]! * m2[2]! + m1[2]! * m2[3]!,
    m1[1]! * m2[2]! + m1[3]! * m2[3]!,
    m1[0]! * m2[4]! + m1[2]! * m2[5]! + m1[4]!,
    m1[1]! * m2[4]! + m1[3]! * m2[5]! + m1[5]!,
  ];
}

export function applyToPoint(m: ArrayLike<number>, x: number, y: number): [number, number] {
  return [m[0]! * x + m[2]! * y + m[4]!, m[1]! * x + m[3]! * y + m[5]!];
}

export interface TextItemGeometry {
  transform: number[];
  width: number;
  height: number;
}

export interface TextStyleMetrics {
  ascent?: number;
  descent?: number;
  vertical?: boolean;
}

/**
 * Device-space bounding box of a text item. Mirrors the layout math pdf.js uses for its text
 * layer: the item transform (already multiplied by the CTM) is mapped through the viewport
 * transform; the glyph height is the length of the transformed up vector; the advance width is
 * `item.width` page units scaled to pixels.
 */
export function itemDeviceBox(
  item: TextItemGeometry,
  style: TextStyleMetrics | undefined,
  viewportTransform: ArrayLike<number>,
  scale: number,
): DeviceBox {
  const tx = multiply(viewportTransform, item.transform);
  const advance = Math.hypot(tx[0], tx[1]) || 1;
  const rise = Math.hypot(tx[2], tx[3]) || 1;
  const ex = [tx[0] / advance, tx[1] / advance] as const;
  const ey = [tx[2] / rise, tx[3] / rise] as const;
  const heightPx = rise;
  const widthPx = (style?.vertical ? item.height : item.width) * scale;
  const ascent = (style?.ascent || 0.8) * heightPx;
  const descent = Math.abs(style?.descent || 0.2) * heightPx;
  const local: [number, number][] = [
    [0, -descent],
    [widthPx, -descent],
    [widthPx, ascent],
    [0, ascent],
  ];
  const corners = local.map(([along, up]): [number, number] => [
    tx[4] + ex[0] * along + ey[0] * up,
    tx[5] + ex[1] * along + ey[1] * up,
  ]);
  const xs = corners.map((c) => c[0]);
  const ys = corners.map((c) => c[1]);
  return {
    x0: Math.min(...xs),
    y0: Math.min(...ys),
    x1: Math.max(...xs),
    y1: Math.max(...ys),
    heightPx,
    angleDeg: (Math.atan2(tx[1], tx[0]) * 180) / Math.PI,
  };
}

/** Device-space box of a PDF user-space rectangle [x0, y0, x1, y1]. */
export function rectDeviceBox(
  rect: ArrayLike<number>,
  viewportTransform: ArrayLike<number>,
): DeviceBox {
  const points = [
    applyToPoint(viewportTransform, rect[0]!, rect[1]!),
    applyToPoint(viewportTransform, rect[2]!, rect[1]!),
    applyToPoint(viewportTransform, rect[2]!, rect[3]!),
    applyToPoint(viewportTransform, rect[0]!, rect[3]!),
  ];
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return {
    x0: Math.min(...xs),
    y0: Math.min(...ys),
    x1: Math.max(...xs),
    y1: Math.max(...ys),
    heightPx: Math.max(...ys) - Math.min(...ys),
    angleDeg: 0,
  };
}

export function boxesIntersect(a: DeviceBox, b: DeviceBox, tolerance = 0.5): boolean {
  return (
    a.x0 < b.x1 + tolerance &&
    a.x1 > b.x0 - tolerance &&
    a.y0 < b.y1 + tolerance &&
    a.y1 > b.y0 - tolerance
  );
}

export function unionBox(a: DeviceBox, b: DeviceBox): DeviceBox {
  return {
    x0: Math.min(a.x0, b.x0),
    y0: Math.min(a.y0, b.y0),
    x1: Math.max(a.x1, b.x1),
    y1: Math.max(a.y1, b.y1),
    heightPx: Math.max(a.heightPx, b.heightPx),
    angleDeg: a.angleDeg,
  };
}

/** How much of `inner` lies inside `outer`, from 0 to 1. */
export function coverageRatio(inner: DeviceBox, outer: DeviceBox): number {
  const width = Math.max(0, Math.min(inner.x1, outer.x1) - Math.max(inner.x0, outer.x0));
  const height = Math.max(0, Math.min(inner.y1, outer.y1) - Math.max(inner.y0, outer.y0));
  const area = Math.max(1e-6, (inner.x1 - inner.x0) * (inner.y1 - inner.y0));
  return (width * height) / area;
}
