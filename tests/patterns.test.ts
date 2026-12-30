import { describe, expect, it } from 'vitest';
import { ibanValid, luhnValid, PATTERNS, scanPatterns } from '../src/core/patterns';
import { PATTERN_IDS } from '../src/core/types';

const ids = (text: string) =>
  scanPatterns(text, PATTERN_IDS).map((match) => `${match.pattern}:${match.matched}`);

describe('validators', () => {
  it('checks Luhn', () => {
    expect(luhnValid('4111111111111111')).toBe(true);
    expect(luhnValid('4111111111111112')).toBe(false);
    expect(luhnValid('411111111111')).toBe(false);
  });

  it('checks IBAN structure, country length and mod-97', () => {
    expect(ibanValid('GB82 WEST 1234 5698 7654 32')).toBe(true);
    expect(ibanValid('DE89 3704 0044 0532 0130 00')).toBe(true);
    expect(ibanValid('GB82 WEST 1234 5698 7654 33')).toBe(false);
    expect(ibanValid('GB82 WEST 1234 5698 7654')).toBe(false);
  });
});

describe('scanPatterns', () => {
  it('finds each built-in pattern', () => {
    expect(ids('Contact jane.roe@example.com today')).toEqual(['email:jane.roe@example.com']);
    expect(ids('IBAN GB82 WEST 1234 5698 7654 32.')).toEqual(['iban:GB82 WEST 1234 5698 7654 32']);
    expect(ids('Card 4111 1111 1111 1111 on file')).toEqual(['card:4111 1111 1111 1111']);
    expect(ids('SSN 123-45-6789')).toEqual(['ssn:123-45-6789']);
    expect(ids('Call +1 (555) 010-4477 now')).toEqual(['phone:+1 (555) 010-4477']);
  });

  it('does not report fragments of a number that failed a stronger check', () => {
    expect(ids('4111 1111 1111 1112')).toEqual([]);
  });

  it('lets specific patterns claim their span before the phone pattern', () => {
    expect(ids('Card 4111 1111 1111 1111, phone +44 20 7946 0958')).toEqual([
      'card:4111 1111 1111 1111',
      'phone:+44 20 7946 0958',
    ]);
  });

  it('ignores dates, short numbers and unseparated digit runs as phone numbers', () => {
    expect(ids('Dated 2026-09-18, ref 555-0100, id 123456789012')).toEqual([]);
  });

  it('ignores PDF dates as card numbers', () => {
    expect(ids('4111 1111 1111 1111 D:20261229212000')).toEqual(['card:4111 1111 1111 1111']);
    expect(ids("D:20261229212000Z00'00'")).toEqual([]);
    expect(ids("D:202612290905-05'00'")).toEqual([]);
    expect(ids('D:4111111111111111')).toEqual(['card:4111111111111111']);
  });

  it('rejects SSNs with invalid groups', () => {
    expect(ids('000-45-6789 and 123-00-6789 and 123-45-0000')).toEqual([]);
  });

  it('only runs the selected patterns', () => {
    expect(
      scanPatterns('jane.roe@example.com 123-45-6789', ['ssn']).map((match) => match.pattern),
    ).toEqual(['ssn']);
  });

  it('runs in bounded time on long digit runs', () => {
    const text = `${'1234 '.repeat(40_000)}\n${'9'.repeat(50_000)}`;
    const started = performance.now();
    scanPatterns(text, PATTERN_IDS);
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  it('declares every pattern with the global flag', () => {
    for (const definition of PATTERNS) expect(definition.regex.flags).toContain('g');
  });
});
