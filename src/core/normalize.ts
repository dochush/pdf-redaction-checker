// Text normalization and term matching. Pure functions; used by the worker and by tests.

export interface FoldedText {
  /** Case-folded, NFKC-normalized text with whitespace runs collapsed to one space. */
  folded: string;
  /** For each folded character, the index of the originating character in the source text. */
  map: number[];
  source: string;
}

const WHITESPACE = /\s/u;

/** Folds text for matching while keeping a map back to the original indices. */
export function foldText(source: string): FoldedText {
  let folded = '';
  const map: number[] = [];
  let pendingSpace = false;
  let index = 0;
  for (const char of source) {
    if (WHITESPACE.test(char)) {
      pendingSpace = folded.length > 0;
    } else {
      const normalized = char.normalize('NFKC').toLowerCase();
      if (pendingSpace) {
        folded += ' ';
        map.push(index);
        pendingSpace = false;
      }
      for (const _ of normalized) {
        map.push(index);
        void _;
      }
      folded += normalized;
    }
    index += char.length;
  }
  return { folded, map, source };
}

export function foldTerm(term: string): string {
  return term.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim();
}

export const digitsOnly = (text: string): string => text.replace(/\D/gu, '');

export interface TermMatch {
  start: number;
  end: number;
  matched: string;
  partial: boolean;
}

/** Whether a term should also be compared digits-only (account numbers, identifiers). */
export function isNumericTerm(term: string): boolean {
  const digits = digitsOnly(term);
  return digits.length >= 4 && digits.length >= Math.ceil(term.replace(/\s/gu, '').length * 0.6);
}

/** Finds all occurrences of a term in a text, with numeric-aware matching. */
export function findTerm(text: FoldedText, term: string): TermMatch[] {
  const matches: TermMatch[] = [];
  const foldedTerm = foldTerm(term);
  if (!foldedTerm) return matches;
  const seen = new Set<number>();
  let from = 0;
  while (from <= text.folded.length) {
    const at = text.folded.indexOf(foldedTerm, from);
    if (at < 0) break;
    const start = text.map[at];
    const lastIndex = text.map[at + foldedTerm.length - 1];
    if (start !== undefined && lastIndex !== undefined) {
      const lastLength = String.fromCodePoint(text.source.codePointAt(lastIndex) ?? 32).length;
      const end = lastIndex + lastLength;
      if (!seen.has(start)) {
        seen.add(start);
        matches.push({ start, end, matched: text.source.slice(start, end), partial: false });
      }
    }
    from = at + 1;
  }
  if (isNumericTerm(term)) {
    const termDigits = digitsOnly(term);
    const digitMap: number[] = [];
    let digits = '';
    for (let index = 0; index < text.source.length; index += 1) {
      const code = text.source.charCodeAt(index);
      if (code >= 48 && code <= 57) {
        digits += text.source[index];
        digitMap.push(index);
      }
    }
    let at = 0;
    while (at <= digits.length) {
      const found = digits.indexOf(termDigits, at);
      if (found < 0) break;
      const start = digitMap[found]!;
      const end = digitMap[found + termDigits.length - 1]! + 1;
      const runStart = found === 0 || isSeparatedFrom(text.source, digitMap[found - 1]!, start);
      const runEnd =
        found + termDigits.length >= digits.length ||
        isSeparatedFrom(text.source, end - 1, digitMap[found + termDigits.length]!);
      // A 4–6 digit term inside a longer run counts only when it ends the run (last digits).
      const insideLongerRun = !runStart || !runEnd;
      if (insideLongerRun && termDigits.length <= 6 && !runEnd) {
        at = found + 1;
        continue;
      }
      if (!seen.has(start)) {
        seen.add(start);
        matches.push({
          start,
          end,
          matched: text.source.slice(start, end),
          partial: insideLongerRun,
        });
      }
      at = found + 1;
    }
  }
  return matches.sort((a, b) => a.start - b.start);
}

// Two digits belong to the same run when only spaces, hyphens or dots separate them.
function isSeparatedFrom(source: string, previousDigit: number, nextDigit: number): boolean {
  const between = source.slice(previousDigit + 1, nextDigit);
  return !/^[\s.-]*$/u.test(between);
}

/** Excerpt around a match with a stable amount of context on each side. */
export function excerptAround(source: string, start: number, end: number, context = 40): string {
  const from = Math.max(0, start - context);
  const to = Math.min(source.length, end + context);
  const prefix = from > 0 ? '…' : '';
  const suffix = to < source.length ? '…' : '';
  return `${prefix}${source.slice(from, to).replace(/\s+/gu, ' ')}${suffix}`;
}

/** Tokens used to compare document revisions: words of three or more letters, digit runs of four or more. */
export function significantTokens(text: string): string[] {
  const tokens: string[] = [];
  for (const match of text
    .normalize('NFKC')
    .toLowerCase()
    .matchAll(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu)) {
    const token = match[0].replace(/^[.'’-]+|[.'’-]+$/gu, '');
    const digits = digitsOnly(token).length;
    const letters = token.length - digits;
    if (digits >= 4 || letters >= 3) tokens.push(token);
  }
  return tokens;
}
