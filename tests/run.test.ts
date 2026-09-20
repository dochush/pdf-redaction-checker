// Behaviour of the run orchestration: cancellation, limits, passwords, options.
import { describe, expect, it } from 'vitest';
import { MAX_FILE_BYTES } from '../src/core/thresholds';
import { CHECK_IDS, type CheckCoverage, type CoverageStatement } from '../src/core/types';
import { runBytes, runFixture } from './helpers/run-fixture';

const check = (statement: CoverageStatement, id: CheckCoverage['id']): CheckCoverage =>
  statement.checks.find((entry) => entry.id === id)!;

const othersThanFile = CHECK_IDS.filter((id) => id !== 'file');

describe('page ranges', () => {
  it('reports a page range as incomplete coverage and an unverified result', async () => {
    const statement = await runFixture('many-pages.pdf', { pageRange: [1, 10] });
    expect(statement.resultClass).toBe('unverified');
    expect(statement.pagesRequested).toEqual([1, 10]);
    expect(check(statement, 'text_layer')).toMatchObject({
      status: 'incomplete',
      reason: 'page_range',
      pagesCovered: 10,
      pagesTotal: 60,
    });
    expect(check(statement, 'hidden_text')).toMatchObject({
      status: 'incomplete',
      reason: 'page_range',
    });
    expect(check(statement, 'annotations')).toMatchObject({
      status: 'incomplete',
      reason: 'page_range',
    });
    expect(check(statement, 'metadata').status).toBe('complete');
  });

  it('does not ask about large documents below the threshold', async () => {
    let asked = 0;
    const statement = await runFixture('many-pages.pdf', {
      confirmLargeDocument: async () => {
        asked += 1;
        return null;
      },
    });
    expect(asked).toBe(0);
    expect(statement.pagesRequested).toBeNull();
    expect(check(statement, 'text_layer')).toMatchObject({
      status: 'complete',
      pagesCovered: 60,
      pagesTotal: 60,
    });
  });
});

describe('cancellation', () => {
  it('returns unverified when cancelled before the file is opened', async () => {
    const controller = new AbortController();
    controller.abort();
    const statement = await runFixture('clean-text.pdf', { signal: controller.signal });
    expect(statement.resultClass).toBe('unverified');
    expect(statement.diagnostics.cancelled).toBe(true);
    expect(check(statement, 'file').status).toBe('complete');
    for (const id of othersThanFile) {
      expect(check(statement, id), id).toMatchObject({ status: 'incomplete', reason: 'cancelled' });
    }
  });

  it('returns unverified when cancelled while pages are being checked', async () => {
    const controller = new AbortController();
    const statement = await runFixture('many-pages.pdf', {
      signal: controller.signal,
      onProgress: (event) => {
        if (event.phase === 'pages' && event.page === 5) controller.abort();
      },
    });
    expect(statement.resultClass).toBe('unverified');
    expect(statement.diagnostics.cancelled).toBe(true);
    expect(check(statement, 'metadata').status).toBe('complete');
    expect(check(statement, 'text_layer')).toMatchObject({
      status: 'incomplete',
      reason: 'cancelled',
    });
    expect(check(statement, 'search')).toMatchObject({ status: 'incomplete', reason: 'cancelled' });
  });
});

describe('files that cannot be checked', () => {
  it('refuses files above the size limit without opening them', async () => {
    const statement = await runBytes('huge.pdf', new Uint8Array(MAX_FILE_BYTES + 1));
    expect(statement.resultClass).toBe('unverified');
    expect(check(statement, 'file').status).toBe('complete');
    expect(statement.file.sha256).toMatch(/^[0-9a-f]{64}$/u);
    for (const id of othersThanFile) {
      expect(check(statement, id), id).toMatchObject({
        status: 'incomplete',
        reason: 'file_too_large',
      });
    }
    expect(statement.limits.some((limit) => limit.includes('was not opened'))).toBe(true);
  });

  it('treats a file that is not a PDF as unverified with a parse error', async () => {
    const statement = await runBytes(
      'notes.txt',
      new TextEncoder().encode('This is not a PDF file.\n'),
    );
    expect(statement.resultClass).toBe('unverified');
    expect(statement.file.pageCount).toBeNull();
    for (const id of othersThanFile) {
      expect(check(statement, id), id).toMatchObject({ status: 'failed', reason: 'parse_error' });
    }
    expect(statement.findings).toEqual([]);
  });

  it('treats an empty file as unverified', async () => {
    const statement = await runBytes('empty.pdf', new Uint8Array(0));
    expect(statement.resultClass).toBe('unverified');
    expect(check(statement, 'text_layer').status).toBe('failed');
  });
});

describe('passwords', () => {
  it('asks for the password, reports a wrong one, and gives up cleanly', async () => {
    const calls: boolean[] = [];
    const statement = await runFixture('encrypted-user-password.pdf', {
      requestPassword: async (incorrect) => {
        calls.push(incorrect);
        return calls.length === 1 ? 'not-the-password' : null;
      },
    });
    expect(calls).toEqual([false, true]);
    expect(statement.resultClass).toBe('unverified');
    expect(statement.file.encrypted).toBe(true);
    expect(statement.file.pageCount).toBeNull();
    for (const id of othersThanFile) {
      expect(check(statement, id), id).toMatchObject({
        status: 'incomplete',
        reason: 'password_required',
      });
    }
  });

  it('opens the file when the hook supplies the right password', async () => {
    const statement = await runFixture('encrypted-user-password.pdf', {
      requestPassword: async () => 'roe-2026',
    });
    expect(statement.resultClass).toBe('not_found_in_scope');
    expect(statement.file.encrypted).toBe(true);
    expect(statement.file.pageCount).toBe(1);
  });

  it('fails the checks when no password source exists', async () => {
    const statement = await runFixture('encrypted-user-password.pdf');
    expect(statement.resultClass).toBe('unverified');
    expect(statement.file.encrypted).toBe(true);
    for (const id of othersThanFile) {
      expect(check(statement, id), id).toMatchObject({
        status: 'failed',
        reason: 'password_required',
      });
    }
  });
});

describe('search options', () => {
  it('marks search and pattern scan as not applicable when nothing was requested', async () => {
    const statement = await runFixture('clean-text.pdf');
    expect(statement.resultClass).toBe('not_found_in_scope');
    expect(check(statement, 'search')).toMatchObject({
      status: 'not_applicable',
      reason: 'no_terms',
    });
    expect(check(statement, 'pattern_scan')).toMatchObject({
      status: 'not_applicable',
      reason: 'no_patterns',
    });
    expect(statement.searchTerms).toEqual([]);
    expect(statement.patterns).toEqual([]);
  });

  it('trims and drops empty search terms', async () => {
    const statement = await runFixture('clean-text.pdf', { searchTerms: ['  ', ' Jane Roe ', ''] });
    expect(statement.searchTerms).toEqual(['Jane Roe']);
    expect(check(statement, 'search').status).toBe('complete');
  });

  it('uses only the matched text as the excerpt when excerpts are excluded', async () => {
    const statement = await runFixture('cover-rect-content.pdf', {
      searchTerms: ['Jane Roe'],
      includeExcerpts: false,
    });
    const hits = statement.findings.filter((finding) => finding.type === 'search_term_found');
    expect(hits.length).toBeGreaterThan(0);
    for (const hit of hits) expect(hit.excerpt?.toLowerCase()).toBe('jane roe');
  });

  it('labels hits in hidden text as hidden', async () => {
    const statement = await runFixture('white-text.pdf', { searchTerms: ['Jane Roe'] });
    const hit = statement.findings.find((finding) => finding.type === 'search_term_found');
    expect(hit?.source).toContain('hidden text');
  });
});

describe('incremental history', () => {
  it('explains how earlier revisions were examined', async () => {
    const statement = await runFixture('incremental-update.pdf');
    expect(check(statement, 'incremental_history')).toMatchObject({ status: 'complete' });
    expect(check(statement, 'incremental_history').detail).toContain('2 end-of-file markers');
    expect(
      statement.limits.some((limit) =>
        limit.startsWith('Earlier versions were examined by truncating'),
      ),
    ).toBe(true);
    const finding = statement.findings.find((entry) => entry.type === 'earlier_version_text');
    expect(finding).toMatchObject({ severity: 'risk', page: 1, confidence: 'structural' });
    expect(finding?.excerpt?.toLowerCase()).toContain('jane roe');
  });
});
