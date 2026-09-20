// Term search and pattern scan over everything the other checks collected, executed by the
// environment's scanner (a terminable Web Worker in the browser).
import type { PdfEnvironment } from '../core/env';
import { ScanTimeoutError } from '../core/env';
import { PATTERN_LABELS } from '../core/patterns';
import type { ScanMatch, TextChunk } from '../core/scan-protocol';
import { AbortedError } from '../core/session';
import { SCAN_TIMEOUT_MS } from '../core/thresholds';
import type { CheckCoverage, CheckId, Finding, PatternId } from '../core/types';

export interface SearchContext {
  env: PdfEnvironment;
  signal: AbortSignal;
  now(): number;
  nextId(check: CheckId, type: string): string;
  terms: string[];
  patterns: PatternId[];
  chunks: TextChunk[];
  bytes: Uint8Array;
  includeExcerpts: boolean;
  onProgress?: (done: number, total: number) => void;
}

export interface SearchAnalysis {
  checks: CheckCoverage[];
  findings: Finding[];
}

const SOURCE_LABELS: Record<TextChunk['source'], string> = {
  page_text: 'page text',
  earlier_version: 'an earlier version of the file',
  metadata: 'document information',
  xmp: 'XMP metadata',
  annotation: 'an annotation',
  form_field: 'a form field value',
  outline: 'a bookmark title',
  attachment: 'an attachment name',
  javascript: 'a JavaScript action',
};

const describeLocation = (match: ScanMatch): string => {
  const source = SOURCE_LABELS[match.source];
  const visibility =
    match.source === 'page_text'
      ? match.visibility === 'visible'
        ? ' (visible text)'
        : ' (hidden text)'
      : '';
  // Page text already says whether it is visible; other sources name the field, revision or file.
  const label = match.label && match.source !== 'page_text' ? `, ${match.label}` : '';
  return `${source}${visibility}${label}`;
};

export async function analyzeSearch(context: SearchContext): Promise<SearchAnalysis> {
  const terms = [
    ...new Set(context.terms.map((term) => term.trim()).filter((term) => term.length > 0)),
  ];
  const patterns = context.patterns;
  const started = context.now();
  const findings: Finding[] = [];
  const checks: CheckCoverage[] = [];
  const finish = (status: CheckCoverage['status'], reason?: string, detail?: string) => {
    const durationMs = Math.round(context.now() - started);
    checks.push({
      id: 'search',
      status: terms.length === 0 ? 'not_applicable' : status,
      ...(terms.length === 0 ? { reason: 'no_terms' } : reason ? { reason } : {}),
      ...(detail ? { detail } : {}),
      durationMs,
    });
    checks.push({
      id: 'pattern_scan',
      status: patterns.length === 0 ? 'not_applicable' : status,
      ...(patterns.length === 0 ? { reason: 'no_patterns' } : reason ? { reason } : {}),
      ...(detail ? { detail } : {}),
      durationMs,
    });
    return { checks, findings };
  };
  if (terms.length === 0 && patterns.length === 0) return finish('not_applicable');

  const rawBytes = terms.length > 0 ? context.bytes.slice().buffer : undefined;
  let result;
  try {
    result = await context.env.scan(
      { terms, patterns, chunks: context.chunks, ...(rawBytes ? { rawBytes } : {}) },
      {
        signal: context.signal,
        timeoutMs: SCAN_TIMEOUT_MS,
        ...(context.onProgress ? { onProgress: context.onProgress } : {}),
      },
    );
  } catch (error) {
    if (error instanceof AbortedError || context.signal.aborted) throw new AbortedError();
    if (error instanceof ScanTimeoutError) {
      if (error.partial) addMatches(error.partial.matches);
      return finish(
        'incomplete',
        'timeout',
        'the scan exceeded its time budget; partial results only',
      );
    }
    return finish('failed', 'exception', error instanceof Error ? error.message : String(error));
  }

  function addMatches(matches: ScanMatch[]) {
    const seen = new Set<string>();
    for (const match of matches) {
      const key = `${match.kind}:${match.term ?? match.pattern}:${match.source}:${match.page ?? ''}:${match.label ?? ''}:${match.matched}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const location = describeLocation(match);
      if (match.kind === 'term') {
        findings.push({
          id: context.nextId('search', 'search_term_found'),
          check: 'search',
          type: 'search_term_found',
          severity: 'risk',
          confidence: 'literal',
          title: `"${match.term}" found in ${location}`,
          detail: match.partial
            ? 'The digits of the term match the end of a longer number (a "last digits" match). Confirm whether it is the same identifier.'
            : 'The term you asked for is still in the file at this location.',
          ...(match.page !== undefined ? { page: match.page } : {}),
          ...(context.includeExcerpts ? { excerpt: match.excerpt } : { excerpt: match.matched }),
          source: location,
        });
      } else {
        const inVisibleText = match.source === 'page_text' && match.visibility === 'visible';
        findings.push({
          id: context.nextId('pattern_scan', 'pattern_match'),
          check: 'pattern_scan',
          type: 'pattern_match',
          severity: inVisibleText ? 'review' : 'risk',
          confidence: 'pattern',
          title: `${PATTERN_LABELS[match.pattern!]} pattern in ${location}`,
          detail: inVisibleText
            ? 'Pattern match, unverified. The value is in visible page text; decide whether it should have been removed.'
            : 'Pattern match, unverified. The value sits where a reader does not display it, which usually means it survived redaction.',
          ...(match.page !== undefined ? { page: match.page } : {}),
          excerpt: context.includeExcerpts ? match.excerpt : match.matched,
          source: location,
        });
      }
    }
  }
  addMatches(result.matches);

  // Literal bytes of a term that no parsed object accounts for: probably unreferenced content.
  const matchedTerms = new Set(
    result.matches.filter((match) => match.kind === 'term').map((match) => match.term),
  );
  const reported = new Set<string>();
  for (const raw of result.rawMatches) {
    if (matchedTerms.has(raw.term) || reported.has(raw.term)) continue;
    reported.add(raw.term);
    findings.push({
      id: context.nextId('search', 'raw_bytes_match'),
      check: 'search',
      type: 'raw_bytes_match',
      severity: 'risk',
      confidence: 'literal',
      title: `"${raw.term}" exists as literal bytes in the file`,
      detail: `The term was found in the raw bytes (${raw.encoding}, offset ${raw.offset}) but not in any parsed page, annotation, form field or metadata. It may sit in an unreferenced object or an uncompressed stream that readers ignore; compressed streams are not visible to this search.`,
      excerpt: raw.term,
      source: 'raw file bytes',
    });
  }
  return finish(
    'complete',
    undefined,
    `${result.matches.length} match(es), ${result.rawMatches.length} raw byte match(es), ${Math.round(result.elapsedMs)} ms`,
  );
}
