import { describe, expect, it } from 'vitest';
import {
  CHECK_LABELS,
  classify,
  countBySeverity,
  renderStatementText,
  RESULT_LABELS,
  sortFindings,
  STANDING_LIMITS,
} from '../src/core/report';
import {
  CHECK_IDS,
  type CheckCoverage,
  type CoverageStatement,
  type Finding,
} from '../src/core/types';

const finding = (overrides: Partial<Finding>): Finding => ({
  id: 'hidden_text.invisible_text.1',
  check: 'hidden_text',
  type: 'invisible_text',
  severity: 'risk',
  confidence: 'structural',
  title: 'title',
  detail: 'detail',
  ...overrides,
});

const check = (
  status: CheckCoverage['status'],
  id: CheckCoverage['id'] = 'metadata',
): CheckCoverage => ({
  id,
  status,
  durationMs: 1,
});

describe('classify', () => {
  it('ranks risk above incomplete above clean', () => {
    expect(classify([finding({ severity: 'risk' })], [check('failed')])).toBe('risk_found');
    expect(classify([finding({ severity: 'review' })], [check('incomplete')])).toBe('unverified');
    expect(classify([finding({ severity: 'review' })], [check('failed')])).toBe('unverified');
    expect(
      classify(
        [finding({ severity: 'review' }), finding({ severity: 'info' })],
        [check('complete')],
      ),
    ).toBe('not_found_in_scope');
  });

  it('does not treat not-applicable checks as a verification gap', () => {
    expect(classify([], [check('complete'), check('not_applicable', 'search')])).toBe(
      'not_found_in_scope',
    );
  });
});

describe('labels', () => {
  it('uses the three documented result labels', () => {
    expect(RESULT_LABELS).toEqual({
      risk_found: 'Risk found',
      not_found_in_scope: "No issue found within this check's coverage",
      unverified: 'Could not verify',
    });
  });

  it('labels every check', () => {
    for (const id of CHECK_IDS) expect(CHECK_LABELS[id].length).toBeGreaterThan(0);
  });
});

describe('sorting and counting', () => {
  it('sorts by severity, then page, then id', () => {
    const sorted = sortFindings([
      finding({ id: 'b.x.1', severity: 'info' }),
      finding({ id: 'a.x.2', severity: 'risk', page: 3 }),
      finding({ id: 'a.x.1', severity: 'risk', page: 1 }),
      finding({ id: 'c.x.1', severity: 'review' }),
    ]);
    expect(sorted.map((entry) => entry.id)).toEqual(['a.x.1', 'a.x.2', 'c.x.1', 'b.x.1']);
  });

  it('counts by severity', () => {
    expect(countBySeverity([finding({}), finding({ severity: 'info' })])).toEqual({
      risk: 1,
      review: 0,
      info: 1,
    });
  });
});

describe('renderStatementText', () => {
  it('renders the result, every check, findings and limits', () => {
    const statement: CoverageStatement = {
      schemaVersion: 1,
      tool: {
        name: 'Checker',
        version: '0.1.0',
        commit: 'abc',
        pdfjsVersion: '6.3.289',
        url: 'https://example.org/',
      },
      file: {
        name: 'a.pdf',
        bytes: 10,
        sha256: 'f'.repeat(64),
        pageCount: 2,
        pdfVersion: '1.7',
        encrypted: false,
      },
      startedAt: '2026-09-18T00:00:00.000Z',
      finishedAt: '2026-09-18T00:00:01.000Z',
      resultClass: 'risk_found',
      checks: CHECK_IDS.map((id) => check(id === 'search' ? 'not_applicable' : 'complete', id)),
      findings: [finding({ page: 2, excerpt: 'Jane Roe' })],
      searchTerms: [],
      patterns: ['email'],
      pagesRequested: [1, 2],
      limits: [...STANDING_LIMITS, 'Custom limit.'],
      diagnostics: { pdfjsWarnings: 2, cancelled: true },
    };
    const text = renderStatementText(statement);
    expect(text).toContain('Result: Risk found');
    expect(text).toContain('Pages: 2 (checked 1–2)');
    for (const id of CHECK_IDS) expect(text).toContain(CHECK_LABELS[id]);
    expect(text).toContain('- [risk] title (page 2): detail');
    expect(text).toContain('    excerpt: Jane Roe');
    expect(text).toContain('Custom limit.');
    expect(text).toContain('pdf.js reported 2 warning(s)');
    expect(text).toContain('The check was cancelled before it finished.');
    expect(text).toContain('Search terms: (none)');
    expect(text).toContain('Patterns: email');
  });
});
