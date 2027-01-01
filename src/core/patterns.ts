// Built-in identifier patterns. Every regular expression is bounded so it runs in linear time,
// and every match is labelled "pattern match, unverified" by the caller.
import type { PatternId } from './types';

export interface PatternMatch {
  pattern: PatternId;
  start: number;
  end: number;
  matched: string;
}

export interface PatternDefinition {
  id: PatternId;
  label: string;
  regex: RegExp;
  validate?: (matched: string) => boolean;
}

export const PATTERN_LABELS: Record<PatternId, string> = {
  email: 'Email address',
  phone: 'Phone number',
  ssn: 'US Social Security number',
  card: 'Payment card number (Luhn-valid)',
  iban: 'IBAN (checksum-valid)',
};

export function luhnValid(digits: string): boolean {
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let double = false;
  for (let index = digits.length - 1; index >= 0; index -= 1) {
    let value = digits.charCodeAt(index) - 48;
    if (value < 0 || value > 9) return false;
    if (double) {
      value *= 2;
      if (value > 9) value -= 9;
    }
    sum += value;
    double = !double;
  }
  return sum % 10 === 0;
}

// IBAN lengths per country (ISO 13616 registry, common subset). Unknown countries rely on mod-97.
const IBAN_LENGTHS: Record<string, number> = {
  AD: 24,
  AE: 23,
  AL: 28,
  AT: 20,
  AZ: 28,
  BA: 20,
  BE: 16,
  BG: 22,
  BH: 22,
  BR: 29,
  BY: 28,
  CH: 21,
  CR: 22,
  CY: 28,
  CZ: 24,
  DE: 22,
  DK: 18,
  DO: 28,
  EE: 20,
  EG: 29,
  ES: 24,
  FI: 18,
  FO: 18,
  FR: 27,
  GB: 22,
  GE: 22,
  GI: 23,
  GL: 18,
  GR: 27,
  GT: 28,
  HR: 21,
  HU: 28,
  IE: 22,
  IL: 23,
  IQ: 23,
  IS: 26,
  IT: 27,
  JO: 30,
  KW: 30,
  KZ: 20,
  LB: 28,
  LC: 32,
  LI: 21,
  LT: 20,
  LU: 20,
  LV: 21,
  MC: 27,
  MD: 24,
  ME: 22,
  MK: 19,
  MR: 27,
  MT: 31,
  MU: 30,
  NL: 18,
  NO: 15,
  PK: 24,
  PL: 28,
  PS: 29,
  PT: 25,
  QA: 29,
  RO: 24,
  RS: 22,
  SA: 24,
  SC: 31,
  SE: 24,
  SI: 19,
  SK: 24,
  SM: 27,
  ST: 25,
  SV: 28,
  TL: 23,
  TN: 24,
  TR: 26,
  UA: 29,
  VA: 22,
  VG: 24,
  XK: 20,
};

export function ibanValid(candidate: string): boolean {
  const compact = candidate.replace(/\s+/gu, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/u.test(compact)) return false;
  const expected = IBAN_LENGTHS[compact.slice(0, 2)];
  if (expected !== undefined && compact.length !== expected) return false;
  const rearranged = compact.slice(4) + compact.slice(0, 4);
  let remainder = 0;
  for (const char of rearranged) {
    const value = char >= 'A' ? String(char.charCodeAt(0) - 55) : char;
    for (const digit of value) remainder = (remainder * 10 + (digit.charCodeAt(0) - 48)) % 97;
  }
  return remainder === 1;
}

// Ordered from most to least specific: an IBAN or card number claims its span before the phone
// pattern can take a fragment of it.
export const PATTERNS: readonly PatternDefinition[] = [
  {
    id: 'email',
    label: PATTERN_LABELS.email,
    regex: /[A-Z0-9._%+-]{1,64}@(?:[A-Z0-9-]{1,63}\.){1,8}[A-Z]{2,24}/giu,
  },
  {
    id: 'iban',
    label: PATTERN_LABELS.iban,
    regex: /(?<![A-Z0-9])[A-Z]{2}\d{2}(?: ?[A-Z0-9]){11,30}(?![A-Z0-9])/gu,
    validate: ibanValid,
  },
  {
    id: 'card',
    label: PATTERN_LABELS.card,
    // The digits of a PDF date (D:20261229212000) pass the Luhn check one time in ten.
    regex:
      /(?<!\d)(?!(?<=\bD:)(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])(?:[01]\d|2[0-3])[0-5]\d)(?:\d[ -]?){12,18}\d(?!\d)/gu,
    validate: (matched) => luhnValid(matched.replace(/\D/gu, '')),
  },
  {
    id: 'ssn',
    label: PATTERN_LABELS.ssn,
    regex: /(?<!\d)(?!000|666|9\d\d)\d{3}[- ](?!00)\d{2}[- ](?!0000)\d{4}(?!\d)/gu,
  },
  {
    id: 'phone',
    label: PATTERN_LABELS.phone,
    // Whole digit groups only: a match may not start or end inside a longer separated number.
    regex:
      /(?<!\d[\s.-]?)(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)|\d{2,4})[\s.-]?\d{3,4}[\s.-]?\d{3,4}(?![\s.-]?\d)/gu,
    validate: (matched) => {
      const digits = matched.replace(/\D/gu, '');
      return digits.length >= 9 && digits.length <= 15 && /[\s().+-]/u.test(matched);
    },
  },
];

/** Runs the selected patterns over one text. Overlapping matches are reported once (first wins). */
export function scanPatterns(text: string, selected: readonly PatternId[]): PatternMatch[] {
  const results: PatternMatch[] = [];
  const claimed: [number, number][] = [];
  for (const definition of PATTERNS) {
    if (!selected.includes(definition.id)) continue;
    const regex = new RegExp(definition.regex.source, definition.regex.flags);
    for (const match of text.matchAll(regex)) {
      const start = match.index;
      const end = start + match[0].length;
      if (definition.validate && !definition.validate(match[0])) continue;
      if (claimed.some(([a, b]) => start < b && end > a)) continue;
      claimed.push([start, end]);
      results.push({ pattern: definition.id, start, end, matched: match[0] });
    }
  }
  return results.sort((a, b) => a.start - b.start);
}
