import Ajv2020 from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import schema from '../schema/coverage-statement.schema.json';
import { STANDING_LIMITS } from '../src/core/report';
import type { CoverageStatement } from '../src/core/types';

const ajv = new Ajv2020({ allErrors: true, strict: true });
const validate = ajv.compile(schema);

const minimal = (): CoverageStatement => ({
  schemaVersion: 1,
  tool: {
    name: 'Checker',
    version: '0.1.0',
    commit: 'abc1234',
    pdfjsVersion: '6.3.289',
    url: 'https://example.org/',
  },
  file: { name: 'a.pdf', bytes: 10, sha256: 'a'.repeat(64), pageCount: 1, encrypted: false },
  startedAt: '2026-09-18T00:00:00.000Z',
  finishedAt: '2026-09-18T00:00:01.000Z',
  resultClass: 'not_found_in_scope',
  checks: [
    'file',
    'document_structure',
    'text_layer',
    'hidden_text',
    'annotations',
    'metadata',
    'attachments',
    'outline',
    'layers',
    'form_fields',
    'javascript',
    'incremental_history',
    'search',
    'pattern_scan',
  ].map((id) => ({
    id: id as CoverageStatement['checks'][number]['id'],
    status: 'complete' as const,
    durationMs: 0,
  })),
  findings: [],
  searchTerms: [],
  patterns: [],
  pagesRequested: null,
  limits: [...STANDING_LIMITS],
  diagnostics: { pdfjsWarnings: 0, cancelled: false },
});

describe('coverage statement schema', () => {
  it('accepts a minimal statement', () => {
    expect(validate(minimal()), JSON.stringify(validate.errors)).toBe(true);
  });

  it('rejects unknown properties at every level', () => {
    const extra = { ...minimal(), certificate: true } as unknown;
    expect(validate(extra)).toBe(false);
    const statement = minimal();
    (statement.file as unknown as Record<string, unknown>).verdict = 'clean';
    expect(validate(statement)).toBe(false);
  });

  it('rejects result classes outside the three defined ones', () => {
    const statement = minimal();
    (statement as unknown as Record<string, unknown>).resultClass = 'clean';
    expect(validate(statement)).toBe(false);
  });

  it('requires exactly one entry per check', () => {
    const statement = minimal();
    statement.checks = statement.checks.slice(1);
    expect(validate(statement)).toBe(false);
  });

  it('validates finding shape', () => {
    const statement = minimal();
    statement.resultClass = 'risk_found';
    statement.findings = [
      {
        id: 'hidden_text.text_under_dark_cover.1',
        check: 'hidden_text',
        type: 'text_under_dark_cover',
        severity: 'risk',
        confidence: 'rendered',
        title: 'Text is still present under a dark cover',
        detail: 'detail',
        page: 1,
        bbox: [0, 0, 10, 10],
        excerpt: 'Jane Roe',
        source: 'page content',
      },
    ];
    expect(validate(statement), JSON.stringify(validate.errors)).toBe(true);
    statement.findings[0]!.id = 'not a valid id';
    expect(validate(statement)).toBe(false);
  });
});
