import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzePdf, pdfjsVersion } from '../../src/core/run';
import type {
  AnalysisOptions,
  CoverageStatement,
  ProgressEvent,
  ToolInfo,
} from '../../src/core/types';
import { createNodeEnvironment } from './pdf-env.node';

export const fixturesDir = fileURLToPath(new URL('../../fixtures/', import.meta.url));

export const testTool: ToolInfo = {
  name: 'DocHush PDF Redaction Checker',
  version: 'test',
  commit: 'test',
  pdfjsVersion,
  url: 'https://github.com/dochush/pdf-redaction-checker',
};

export interface RunFixtureOptions extends Partial<AnalysisOptions> {
  signal?: AbortSignal;
  onProgress?: (event: ProgressEvent) => void;
  confirmLargeDocument?: (pageCount: number) => Promise<[number, number] | null>;
  requestPassword?: (incorrect: boolean) => Promise<string | null>;
}

export async function runBytes(
  name: string,
  bytes: Uint8Array,
  options: RunFixtureOptions = {},
): Promise<CoverageStatement> {
  const { signal, onProgress, confirmLargeDocument, requestPassword, ...analysis } = options;
  return analyzePdf(
    { name, bytes },
    {
      searchTerms: analysis.searchTerms ?? [],
      patterns: analysis.patterns ?? [],
      includeExcerpts: analysis.includeExcerpts ?? true,
      ...(analysis.pageRange ? { pageRange: analysis.pageRange } : {}),
      ...(analysis.password !== undefined ? { password: analysis.password } : {}),
    },
    createNodeEnvironment(),
    {
      signal: signal ?? new AbortController().signal,
      tool: testTool,
      ...(onProgress ? { onProgress } : {}),
      ...(confirmLargeDocument ? { confirmLargeDocument } : {}),
      ...(requestPassword ? { requestPassword } : {}),
    },
  );
}

export async function readFixture(name: string): Promise<Uint8Array> {
  return new Uint8Array(await readFile(path.join(fixturesDir, name)));
}

export async function runFixture(
  name: string,
  options: RunFixtureOptions = {},
): Promise<CoverageStatement> {
  return runBytes(name, await readFixture(name), options);
}
