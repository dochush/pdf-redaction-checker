// Wording the product documentation forbids in anything the checker says about a file. A finding
// or statement that used these words would claim more than the checks can show.
export const BANNED_WORDS: readonly { label: string; pattern: RegExp }[] = [
  { label: 'safe', pattern: /\bsafe\b/iu },
  { label: '100%', pattern: /\b100\s?%/u },
  { label: 'certified', pattern: /\bcertif(?:ied|ies|y|ying)\b/iu },
  { label: 'compliant', pattern: /\bcompliant\b/iu },
  { label: 'zero leak', pattern: /\bzero[\s-]*leak/iu },
  { label: 'guaranteed', pattern: /\bguarantee/iu },
  { label: 'certificate', pattern: /\bcertificat/iu },
  { label: 'no PII', pattern: /\bno\s+PII\b/iu },
];

export function findBannedWords(text: string): string[] {
  return BANNED_WORDS.filter(({ pattern }) => pattern.test(text)).map(({ label }) => label);
}

export function assertNoBannedWords(text: string, label: string): void {
  const hits = findBannedWords(text);
  if (hits.length > 0) {
    throw new Error(`${label} contains forbidden wording: ${hits.join(', ')}`);
  }
}
