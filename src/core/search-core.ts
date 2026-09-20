// Term and pattern search over text chunks and raw bytes. Runs inside the scan worker in the
// browser and in-process in Node tests. No DOM, no pdf.js.
import { excerptAround, findTerm, foldText } from './normalize';
import { scanPatterns } from './patterns';
import type { RawMatch, ScanMatch, ScanRequest, ScanResult } from './scan-protocol';

export function indexOfBytes(haystack: Uint8Array, needle: Uint8Array, from = 0): number {
  if (needle.length === 0) return -1;
  const first = needle[0]!;
  const last = haystack.length - needle.length;
  let at = haystack.indexOf(first, from);
  while (at >= 0 && at <= last) {
    let matched = true;
    for (let offset = 1; offset < needle.length; offset += 1) {
      if (haystack[at + offset] !== needle[offset]) {
        matched = false;
        break;
      }
    }
    if (matched) return at;
    at = haystack.indexOf(first, at + 1);
  }
  return -1;
}

export function latin1Bytes(text: string): Uint8Array | null {
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code > 0xff) return null;
    bytes[index] = code;
  }
  return bytes;
}

export function utf16beBytes(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length * 2);
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    bytes[index * 2] = code >> 8;
    bytes[index * 2 + 1] = code & 0xff;
  }
  return bytes;
}

export function searchRawBytes(bytes: Uint8Array, terms: string[], limitPerTerm = 5): RawMatch[] {
  const results: RawMatch[] = [];
  for (const term of terms) {
    const trimmed = term.trim();
    if (trimmed.length < 3) continue;
    const encodings: [RawMatch['encoding'], Uint8Array | null][] = [
      ['latin1', latin1Bytes(trimmed)],
      ['utf16be', utf16beBytes(trimmed)],
    ];
    for (const [encoding, needle] of encodings) {
      if (!needle) continue;
      let from = 0;
      let count = 0;
      while (count < limitPerTerm) {
        const at = indexOfBytes(bytes, needle, from);
        if (at < 0) break;
        results.push({ term: trimmed, encoding, offset: at });
        count += 1;
        from = at + needle.length;
      }
    }
  }
  return results;
}

export function runScan(
  request: ScanRequest,
  onProgress?: (done: number, total: number) => void,
  now: () => number = () => Date.now(),
): ScanResult {
  const started = now();
  const matches: ScanMatch[] = [];
  const terms = request.terms.map((term) => term.trim()).filter((term) => term.length > 0);
  const total = request.chunks.length + (request.rawBytes ? 1 : 0);
  request.chunks.forEach((chunk, index) => {
    if (chunk.text.length === 0) return;
    const folded = foldText(chunk.text);
    for (const term of terms) {
      for (const match of findTerm(folded, term)) {
        matches.push({
          kind: 'term',
          term,
          matched: match.matched,
          excerpt: excerptAround(chunk.text, match.start, match.end),
          source: chunk.source,
          visibility: chunk.visibility,
          ...(chunk.page !== undefined ? { page: chunk.page } : {}),
          ...(chunk.label !== undefined ? { label: chunk.label } : {}),
          ...(match.partial ? { partial: true } : {}),
        });
      }
    }
    if (request.patterns.length > 0) {
      for (const match of scanPatterns(chunk.text, request.patterns)) {
        matches.push({
          kind: 'pattern',
          pattern: match.pattern,
          matched: match.matched,
          excerpt: excerptAround(chunk.text, match.start, match.end),
          source: chunk.source,
          visibility: chunk.visibility,
          ...(chunk.page !== undefined ? { page: chunk.page } : {}),
          ...(chunk.label !== undefined ? { label: chunk.label } : {}),
        });
      }
    }
    onProgress?.(index + 1, total);
  });
  const rawMatches = request.rawBytes
    ? searchRawBytes(new Uint8Array(request.rawBytes), terms)
    : [];
  onProgress?.(total, total);
  return { matches, rawMatches, elapsedMs: Math.max(0, now() - started) };
}
