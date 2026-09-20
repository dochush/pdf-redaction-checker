import { describe, expect, it } from 'vitest';
import {
  excerptAround,
  findTerm,
  foldTerm,
  foldText,
  isNumericTerm,
  significantTokens,
} from '../src/core/normalize';

describe('foldText', () => {
  it('case-folds, applies NFKC and collapses whitespace while keeping an index map', () => {
    const folded = foldText('Jane  ROE\n ﬁle');
    expect(folded.folded).toBe('jane roe file');
    // "f" and "i" from the ligature both map back to the ligature's index.
    const ligatureIndex = 'Jane  ROE\n ﬁle'.indexOf('ﬁ');
    expect(folded.map[folded.folded.indexOf('fi')]).toBe(ligatureIndex);
    expect(folded.map[folded.folded.indexOf('fi') + 1]).toBe(ligatureIndex);
  });

  it('does not emit a leading space', () => {
    expect(foldText('  Jane').folded).toBe('jane');
  });
});

describe('findTerm', () => {
  it('matches case-insensitively across whitespace differences', () => {
    const matches = findTerm(foldText('Name: JANE   roe.'), 'jane roe');
    expect(matches).toHaveLength(1);
    expect(matches[0]!.matched).toBe('JANE   roe');
    expect(matches[0]!.partial).toBe(false);
  });

  it('matches numbers regardless of grouping', () => {
    const matches = findTerm(foldText('Card 4111 1111 1111 1111 ends'), '4111111111111111');
    expect(matches).toHaveLength(1);
    expect(matches[0]!.matched).toBe('4111 1111 1111 1111');
    expect(matches[0]!.partial).toBe(false);
  });

  it('reports last-digits matches inside a longer number as partial', () => {
    const matches = findTerm(foldText('Ref 1234 5678 done'), '56 78');
    expect(matches).toHaveLength(1);
    expect(matches[0]!.matched).toBe('5678');
    expect(matches[0]!.partial).toBe(true);
  });

  it('does not match a short numeric term in the middle of a longer number', () => {
    expect(findTerm(foldText('Ref 12345678'), '34 56')).toEqual([]);
  });

  it('returns nothing for empty terms', () => {
    expect(findTerm(foldText('anything'), '   ')).toEqual([]);
  });
});

describe('helpers', () => {
  it('classifies numeric terms', () => {
    expect(isNumericTerm('4111 1111 1111 1111')).toBe(true);
    expect(isNumericTerm('Jane Roe')).toBe(false);
    expect(isNumericTerm('A12')).toBe(false);
    expect(isNumericTerm('AB-1234')).toBe(false);
    expect(isNumericTerm('12-34-5678')).toBe(true);
  });

  it('folds terms', () => {
    expect(foldTerm('  Jane\tROE ')).toBe('jane roe');
  });

  it('extracts significant tokens', () => {
    expect(significantTokens('Jane Roe paid 4111 on 2026-09-18 to A1.')).toEqual([
      'jane',
      'roe',
      'paid',
      '4111',
      '2026-09-18',
    ]);
  });

  it('builds excerpts with ellipses', () => {
    expect(excerptAround('abcdefghij', 4, 6, 2)).toBe('…cdefgh…');
    expect(excerptAround('abc', 0, 3)).toBe('abc');
  });
});
