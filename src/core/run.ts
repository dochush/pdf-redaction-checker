// Orchestrates one check run and produces the coverage statement.
import { version as pdfjsVersion } from 'pdfjs-dist';
import { analyzeDocument } from '../checks/document';
import { analyzeHistory } from '../checks/history';
import { analyzePage, type PageAnalysis } from '../checks/page';
import { analyzeSearch } from '../checks/search';
import { headerVersion } from './bytes';
import type { PdfEnvironment } from './env';
import { sha256Hex } from './hash';
import { classify, sortFindings, STANDING_LIMITS } from './report';
import type { TextChunk } from './scan-protocol';
import { AbortedError, openPdf, PasswordRequiredError, PdfParseError } from './session';
import { LARGE_PAGE_COUNT, MAX_FILE_BYTES } from './thresholds';
import {
  CHECK_IDS,
  type AnalysisOptions,
  type CheckCoverage,
  type CheckId,
  type CoverageStatement,
  type Finding,
  type ProgressEvent,
  type ToolInfo,
} from './types';

export interface RunHooks {
  signal: AbortSignal;
  tool: ToolInfo;
  onProgress?: (event: ProgressEvent) => void;
  /** Called once for documents above LARGE_PAGE_COUNT pages. Return a range, or null for all pages. */
  confirmLargeDocument?: (pageCount: number) => Promise<[number, number] | null>;
  /** Called when the file needs a password. Return null to give up. */
  requestPassword?: (incorrect: boolean) => Promise<string | null>;
}

export interface RunInput {
  name: string;
  bytes: Uint8Array;
}

class IdCounter {
  private counts = new Map<string, number>();
  next(check: CheckId, type: string): string {
    const key = `${check}:${type}`;
    const count = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, count);
    return `${check}.${type}.${count}`;
  }
}

function collectWarnings(): { count: () => number; restore: () => void } {
  const original = console.warn;
  let count = 0;
  console.warn = (...args: unknown[]) => {
    if (typeof args[0] === 'string' && args[0].startsWith('Warning:')) count += 1;
    else original.apply(console, args);
  };
  return { count: () => count, restore: () => (console.warn = original) };
}

export async function analyzePdf(
  input: RunInput,
  options: AnalysisOptions,
  env: PdfEnvironment,
  hooks: RunHooks,
): Promise<CoverageStatement> {
  const startedAt = new Date().toISOString();
  const started = env.now();
  const ids = new IdCounter();
  const checks: CheckCoverage[] = [];
  const findings: Finding[] = [];
  const limits = [...STANDING_LIMITS];
  const progress = (event: ProgressEvent) => hooks.onProgress?.(event);
  const now = () => env.now();
  const bytes = input.bytes;
  let cancelled = false;
  const warnings = collectWarnings();

  const statement = (resultOverride?: CoverageStatement['resultClass']): CoverageStatement => {
    for (const id of CHECK_IDS) {
      if (!checks.some((check) => check.id === id)) {
        checks.push({
          id,
          status: 'incomplete',
          reason: cancelled ? 'cancelled' : 'not_run',
          durationMs: 0,
        });
      }
    }
    const ordered = CHECK_IDS.map((id) => checks.find((check) => check.id === id)!);
    const sorted = sortFindings(findings);
    return {
      schemaVersion: 1,
      tool: hooks.tool,
      file,
      startedAt,
      finishedAt: new Date().toISOString(),
      resultClass: resultOverride ?? classify(sorted, ordered),
      checks: ordered,
      findings: sorted,
      searchTerms: options.searchTerms.map((term) => term.trim()).filter(Boolean),
      patterns: options.patterns,
      pagesRequested,
      limits,
      diagnostics: { pdfjsWarnings: warnings.count(), cancelled },
    };
  };

  const file: CoverageStatement['file'] = {
    name: input.name,
    bytes: bytes.length,
    sha256: '',
    pageCount: null,
    encrypted: false,
  };
  let pagesRequested: [number, number] | null = options.pageRange ?? null;

  try {
    progress({ phase: 'hashing', message: 'Computing SHA-256' });
    const hashStart = now();
    file.sha256 = await sha256Hex(bytes);
    const version = headerVersion(bytes);
    if (version) file.pdfVersion = version;
    checks.push({ id: 'file', status: 'complete', durationMs: Math.round(now() - hashStart) });
    if (bytes.length > MAX_FILE_BYTES) {
      for (const id of CHECK_IDS) {
        if (id !== 'file')
          checks.push({ id, status: 'incomplete', reason: 'file_too_large', durationMs: 0 });
      }
      limits.push(
        `The file exceeds ${Math.round(MAX_FILE_BYTES / 1024 / 1024)} MB and was not opened.`,
      );
      return statement('unverified');
    }

    progress({ phase: 'opening', message: 'Opening the PDF' });
    let password = options.password;
    let opened;
    for (;;) {
      hooks.signal.throwIfAborted();
      try {
        opened = await openPdf(bytes, env, {
          signal: hooks.signal,
          ...(password !== undefined ? { password } : {}),
        });
        break;
      } catch (error) {
        if (error instanceof PasswordRequiredError && hooks.requestPassword) {
          const answer = await hooks.requestPassword(error.incorrect);
          if (answer === null) {
            file.encrypted = true;
            for (const id of CHECK_IDS) {
              if (id !== 'file')
                checks.push({
                  id,
                  status: 'incomplete',
                  reason: 'password_required',
                  durationMs: 0,
                });
            }
            return statement('unverified');
          }
          password = answer;
          continue;
        }
        if (error instanceof PasswordRequiredError || error instanceof PdfParseError) {
          for (const id of CHECK_IDS) {
            if (id !== 'file') {
              checks.push({
                id,
                status: 'failed',
                reason:
                  error instanceof PasswordRequiredError ? 'password_required' : 'parse_error',
                detail: error.message,
                durationMs: 0,
              });
            }
          }
          if (error instanceof PasswordRequiredError) file.encrypted = true;
          return statement('unverified');
        }
        throw error;
      }
    }

    const doc = opened.doc;
    try {
      file.pageCount = doc.numPages;
      file.fingerprints = doc.fingerprints;
      progress({ phase: 'document', message: 'Reading document-level data' });
      const documentAnalysis = await analyzeDocument(doc, {
        now,
        nextId: (c, t) => ids.next(c, t),
        signal: hooks.signal,
      });
      checks.push(...documentAnalysis.checks);
      findings.push(...documentAnalysis.findings);
      const chunks: TextChunk[] = [...documentAnalysis.chunks];
      file.encrypted = Boolean(documentAnalysis.info.EncryptFilterName);
      if (documentAnalysis.info.IsLinearized) file.linearized = true;
      if (documentAnalysis.info.PDFFormatVersion)
        file.pdfVersion = documentAnalysis.info.PDFFormatVersion;

      if (
        pagesRequested === null &&
        doc.numPages > LARGE_PAGE_COUNT &&
        hooks.confirmLargeDocument
      ) {
        pagesRequested = await hooks.confirmLargeDocument(doc.numPages);
      }
      const first = pagesRequested ? Math.max(1, pagesRequested[0]) : 1;
      const last = pagesRequested ? Math.min(doc.numPages, pagesRequested[1]) : doc.numPages;
      const pageTotal = doc.numPages;
      const pagesPlanned = Math.max(0, last - first + 1);
      const pageAnalyses: PageAnalysis[] = [];
      const pageStart = now();
      let renderIssues = 0;
      const jsActions: string[] = [];
      for (let number = first; number <= last; number += 1) {
        hooks.signal.throwIfAborted();
        progress({
          phase: 'pages',
          message: `Checking page ${number} of ${pageTotal}`,
          page: number,
          pages: pageTotal,
        });
        const page = await doc.getPage(number);
        const analysis = await analyzePage(doc, page, {
          ocConfig: documentAnalysis.ocConfig,
          signal: hooks.signal,
          now,
          nextId: (c, t) => ids.next(c, t),
        });
        pageAnalyses.push(analysis);
        findings.push(...analysis.findings);
        chunks.push(...analysis.chunks);
        jsActions.push(...analysis.jsActions);
        if (analysis.renderStatus !== 'complete') renderIssues += 1;
        if (number % 50 === 0) await doc.cleanup();
      }
      const pageDuration = Math.round(now() - pageStart);
      const covered = { pagesCovered: pagesPlanned, pagesTotal: pageTotal };
      const pageStatus: CheckCoverage['status'] =
        pagesPlanned < pageTotal ? 'incomplete' : 'complete';
      const pageReason = pagesPlanned < pageTotal ? 'page_range' : undefined;
      checks.push({
        id: 'text_layer',
        status: pageStatus,
        ...(pageReason ? { reason: pageReason } : {}),
        ...covered,
        detail: summarizePageClasses(pageAnalyses),
        durationMs: pageDuration,
      });
      checks.push({
        id: 'hidden_text',
        status: renderIssues > 0 ? 'incomplete' : pageStatus,
        ...(renderIssues > 0
          ? {
              reason: 'render_incomplete',
              detail: `${renderIssues} page(s) could not be rendered and were not sampled`,
            }
          : pageReason
            ? { reason: pageReason }
            : {}),
        pagesCovered: pagesPlanned - renderIssues,
        pagesTotal: pageTotal,
        durationMs: pageDuration,
      });
      checks.push({
        id: 'annotations',
        status: pageStatus,
        ...(pageReason ? { reason: pageReason } : {}),
        ...covered,
        detail: `${pageAnalyses.reduce((sum, page) => sum + page.annotationCount, 0)} annotation(s)`,
        durationMs: pageDuration,
      });
      if (jsActions.length > 0) {
        findings.push({
          id: ids.next('javascript', 'page_javascript'),
          check: 'javascript',
          type: 'page_javascript',
          severity: 'review',
          confidence: 'structural',
          title: `${jsActions.length} page-level JavaScript action(s)`,
          detail:
            'Page open/close scripts are stored with the page and may contain values from the original document.',
          excerpt: jsActions.join(' · ').slice(0, 200),
        });
        chunks.push({
          source: 'javascript',
          text: jsActions.join('\n'),
          visibility: 'not_displayed',
          label: 'page scripts',
        });
      }
      if (
        pageAnalyses.some(
          (page) =>
            page.pageClass === 'image_only' || page.pageClass === 'image_with_invisible_text_layer',
        )
      ) {
        limits.push('Some pages are images; their pixels were not read.');
      }
      if (documentAnalysis.hiddenLayerNames.length > 0) {
        limits.push(
          'Graphics inside hidden layers were not analysed; only text runs inside them are reported.',
        );
      }

      progress({ phase: 'history', message: 'Looking for earlier versions of the file' });
      const history = await analyzeHistory(bytes, {
        env,
        signal: hooks.signal,
        now,
        nextId: (c, t) => ids.next(c, t),
        linearized: Boolean(documentAnalysis.info.IsLinearized),
        currentText: pageAnalyses
          .map((page) => `${page.visibleText}\n${page.hiddenText}`)
          .join('\n'),
      });
      checks.push(history.check);
      findings.push(...history.findings);
      chunks.push(...history.chunks);
      if (history.eofMarkers > 1) {
        limits.push(
          `Earlier versions were examined by truncating the file at previous end-of-file markers (${history.eofMarkers} markers found, ${history.revisionsExamined} earlier revision(s) opened).`,
        );
      }

      progress({ phase: 'search', message: 'Searching terms and patterns' });
      const search = await analyzeSearch({
        env,
        signal: hooks.signal,
        now,
        nextId: (c, t) => ids.next(c, t),
        terms: options.searchTerms,
        patterns: options.patterns,
        chunks,
        bytes,
        includeExcerpts: options.includeExcerpts,
      });
      checks.push(...search.checks);
      findings.push(...search.findings);
    } finally {
      await opened.close();
    }
    progress({ phase: 'done', message: 'Done' });
    return statement();
  } catch (error) {
    if (error instanceof AbortedError || hooks.signal.aborted) {
      cancelled = true;
      return statement('unverified');
    }
    throw error;
  } finally {
    warnings.restore();
    void started;
  }
}

function summarizePageClasses(pages: PageAnalysis[]): string {
  const counts = new Map<string, number>();
  for (const page of pages) counts.set(page.pageClass, (counts.get(page.pageClass) ?? 0) + 1);
  return (
    [...counts.entries()]
      .map(([kind, count]) => `${count} ${kind.replace(/_/gu, ' ')}`)
      .join(', ') || 'no pages'
  );
}

export { pdfjsVersion };
