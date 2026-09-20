// Table-driven corpus test: every fixture is analysed in full and compared with expected.json.
import Ajv2020 from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import expectedJson from '../fixtures/expected.json';
import manifestJson from '../fixtures/manifest.json';
import schema from '../schema/coverage-statement.schema.json';
import { renderStatementText } from '../src/core/report';
import { CHECK_IDS, type PatternId, type ResultClass } from '../src/core/types';
import { assertNoBannedWords } from './helpers/banned-words';
import { runFixture, testTool } from './helpers/run-fixture';

interface ExpectedFinding {
  check: string;
  type: string;
  severity: string;
  page?: number;
}

interface ExpectedFixture {
  resultClass: ResultClass;
  encrypted: boolean;
  pageCount: number | null;
  /** Status (or "status:reason") per check; "*" sets the default for checks not listed. */
  checks: Record<string, string>;
  findings: ExpectedFinding[];
  options?: { password?: string };
}

const EXPECTED = expectedJson as Record<string, ExpectedFixture>;
const MANIFEST = manifestJson as Record<string, { bytes: number; sha256: string }>;
const SEARCH_TERMS = ['Jane Roe', '4111 1111 1111 1111'];
const ALL_PATTERNS: PatternId[] = ['email', 'phone', 'ssn', 'card', 'iban'];

const findingKey = (finding: ExpectedFinding) =>
  `${finding.check}|${finding.type}|${finding.severity}|${finding.page ?? ''}`;

const ajv = new Ajv2020({ allErrors: true, strict: true });
const validate = ajv.compile(schema);

describe('fixture corpus', () => {
  it('expected.json covers exactly the fixtures in manifest.json', () => {
    expect(Object.keys(EXPECTED).sort()).toEqual(Object.keys(MANIFEST).sort());
  });

  for (const [name, want] of Object.entries(EXPECTED)) {
    it(name, async () => {
      const statement = await runFixture(name, {
        searchTerms: SEARCH_TERMS,
        patterns: ALL_PATTERNS,
        ...(want.options?.password !== undefined ? { password: want.options.password } : {}),
      });

      expect(statement.resultClass).toBe(want.resultClass);
      expect(statement.file.encrypted).toBe(want.encrypted);
      expect(statement.file.pageCount).toBe(want.pageCount);
      expect(statement.file.name).toBe(name);
      expect(statement.file.bytes).toBe(MANIFEST[name]!.bytes);
      expect(statement.file.sha256).toBe(MANIFEST[name]!.sha256);
      expect(statement.tool).toEqual(testTool);
      expect(statement.schemaVersion).toBe(1);
      expect(Date.parse(statement.finishedAt)).toBeGreaterThanOrEqual(
        Date.parse(statement.startedAt),
      );
      expect(statement.diagnostics.cancelled).toBe(false);

      // Every check reports exactly once, in the canonical order.
      expect(statement.checks.map((check) => check.id)).toEqual([...CHECK_IDS]);
      const fallback = want.checks['*'] ?? 'complete';
      for (const check of statement.checks) {
        const actual = check.reason ? `${check.status}:${check.reason}` : check.status;
        expect(actual, `check ${check.id}`).toBe(want.checks[check.id] ?? fallback);
        expect(check.durationMs).toBeGreaterThanOrEqual(0);
      }

      expect(statement.findings.map(findingKey).sort()).toEqual(
        want.findings.map(findingKey).sort(),
      );
      for (const finding of statement.findings) {
        expect(finding.id.startsWith(`${finding.check}.${finding.type}.`)).toBe(true);
        expect(finding.title.length).toBeGreaterThan(0);
        expect(finding.detail.length).toBeGreaterThan(0);
        if (finding.page !== undefined) {
          expect(finding.page).toBeGreaterThanOrEqual(1);
          expect(finding.page).toBeLessThanOrEqual(statement.file.pageCount ?? 0);
        }
      }
      expect(new Set(statement.findings.map((finding) => finding.id)).size).toBe(
        statement.findings.length,
      );

      expect(validate(statement), JSON.stringify(validate.errors, null, 2)).toBe(true);
      assertNoBannedWords(renderStatementText(statement), `${name} statement text`);
      assertNoBannedWords(JSON.stringify(statement), `${name} statement JSON`);
    });
  }
});
