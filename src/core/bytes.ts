import { indexOfBytes } from './search-core';

const encoder = new TextEncoder();

/** All positions of an ASCII marker in the file. */
export function findAllMarkers(bytes: Uint8Array, marker: string): number[] {
  const needle = encoder.encode(marker);
  const positions: number[] = [];
  let from = 0;
  while (from <= bytes.length - needle.length) {
    const at = indexOfBytes(bytes, needle, from);
    if (at < 0) break;
    positions.push(at);
    from = at + needle.length;
  }
  return positions;
}

/** Latin-1 view of a byte range (PDF syntax is ASCII; string contents are irrelevant here). */
export function latin1Slice(bytes: Uint8Array, start: number, end: number): string {
  let text = '';
  const stop = Math.min(end, bytes.length);
  for (let index = Math.max(0, start); index < stop; index += 1) {
    text += String.fromCharCode(bytes[index]!);
  }
  return text;
}

/** Number of `/Prev` entries in cross-reference trailers (an indicator of incremental saves). */
export function countPrevEntries(bytes: Uint8Array): number {
  let count = 0;
  for (const at of findAllMarkers(bytes, '/Prev')) {
    const following = latin1Slice(bytes, at + 5, at + 20);
    if (/^\s+\d/u.test(following)) count += 1;
  }
  return count;
}

/** PDF header version, e.g. "1.7", or undefined when the header is missing. */
export function headerVersion(bytes: Uint8Array): string | undefined {
  const head = latin1Slice(bytes, 0, Math.min(1024, bytes.length));
  return /%PDF-(\d\.\d)/u.exec(head)?.[1];
}
