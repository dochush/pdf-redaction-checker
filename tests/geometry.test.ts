import { describe, expect, it } from 'vitest';
import {
  applyToPoint,
  boxesIntersect,
  coverageRatio,
  itemDeviceBox,
  multiply,
  rectDeviceBox,
  unionBox,
} from '../src/core/geometry';

// Viewport of an unrotated 612×792 pt page at scale 1: flips y.
const viewport = [1, 0, 0, -1, 0, 792];

describe('matrix helpers', () => {
  it('multiplies in pdf.js Util.transform order', () => {
    expect(multiply([2, 0, 0, 2, 10, 10], [1, 0, 0, 1, 5, 5])).toEqual([2, 0, 0, 2, 20, 20]);
    expect(multiply([1, 0, 0, 1, 5, 5], [2, 0, 0, 2, 10, 10])).toEqual([2, 0, 0, 2, 15, 15]);
  });

  it('applies a matrix to a point', () => {
    expect(applyToPoint(viewport, 72, 700)).toEqual([72, 92]);
  });
});

describe('itemDeviceBox', () => {
  it('maps upright text to a device box using ascent and descent', () => {
    const box = itemDeviceBox(
      { transform: [12, 0, 0, 12, 72, 700], width: 50, height: 12 },
      { ascent: 0.8, descent: -0.2 },
      viewport,
      1,
    );
    expect(box.x0).toBeCloseTo(72);
    expect(box.x1).toBeCloseTo(122);
    expect(box.y0).toBeCloseTo(82.4);
    expect(box.y1).toBeCloseTo(94.4);
    expect(box.heightPx).toBeCloseTo(12);
    expect(box.angleDeg).toBeCloseTo(0);
  });

  it('handles rotated text', () => {
    const box = itemDeviceBox(
      { transform: [0, 12, -12, 0, 72, 700], width: 50, height: 12 },
      { ascent: 0.8, descent: -0.2 },
      viewport,
      1,
    );
    expect(Math.abs(box.angleDeg)).toBeCloseTo(90);
    expect(box.x0).toBeCloseTo(62.4);
    expect(box.x1).toBeCloseTo(74.4);
    expect(box.y0).toBeCloseTo(42);
    expect(box.y1).toBeCloseTo(92);
  });

  it('scales the advance width with the render scale', () => {
    const box = itemDeviceBox(
      { transform: [10, 0, 0, 10, 0, 0], width: 30, height: 10 },
      undefined,
      [2, 0, 0, -2, 0, 100],
      2,
    );
    expect(box.x1 - box.x0).toBeCloseTo(60);
    expect(box.heightPx).toBeCloseTo(20);
  });
});

describe('rectangles', () => {
  it('maps a user-space rectangle into device space', () => {
    expect(rectDeviceBox([72, 700, 122, 712], viewport)).toMatchObject({
      x0: 72,
      x1: 122,
      y0: 80,
      y1: 92,
    });
  });

  it('detects intersections with a small tolerance', () => {
    const a = { x0: 0, y0: 0, x1: 10, y1: 10, heightPx: 10, angleDeg: 0 };
    expect(boxesIntersect(a, { ...a, x0: 5, x1: 15 })).toBe(true);
    expect(boxesIntersect(a, { ...a, x0: 11, x1: 15 })).toBe(false);
    expect(boxesIntersect(a, { ...a, x0: 10.2, x1: 15 })).toBe(true);
  });

  it('computes coverage ratios and unions', () => {
    const outer = { x0: 0, y0: 0, x1: 10, y1: 10, heightPx: 10, angleDeg: 0 };
    const inner = { x0: 2, y0: 2, x1: 4, y1: 4, heightPx: 2, angleDeg: 0 };
    expect(coverageRatio(inner, outer)).toBeCloseTo(1);
    expect(coverageRatio({ ...inner, x0: 9, x1: 11 }, outer)).toBeCloseTo(0.5);
    expect(unionBox(inner, { ...inner, x1: 20 })).toMatchObject({ x0: 2, x1: 20, y0: 2, y1: 4 });
  });
});
