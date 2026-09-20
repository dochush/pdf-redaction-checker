// Earlier revisions kept by incremental saves. The file is truncated at each previous %%EOF and
// opened as its own document; text that existed then but not now is reported. This is not an
// exhaustive audit of unreferenced objects, and the statement says so.
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { countPrevEntries, findAllMarkers } from '../core/bytes';
import type { PdfEnvironment } from '../core/env';
import { excerptAround, significantTokens } from '../core/normalize';
import type { TextChunk } from '../core/scan-protocol';
import { AbortedError, openPdf } from '../core/session';
import {
  HISTORY_LARGE_FILE_BYTES,
  HISTORY_MAX_REVISIONS,
  HISTORY_TIMEOUT_MS,
} from '../core/thresholds';
import type { CheckCoverage, CheckId, Finding } from '../core/types';

export interface HistoryContext {
  env: PdfEnvironment;
  signal: AbortSignal;
  now(): number;
  nextId(check: CheckId, type: string): string;
  linearized: boolean;
  /** Text of every page of the current revision (visible and hidden), joined. */
  currentText: string;
}

export interface HistoryAnalysis {
  check: CheckCoverage;
  findings: Finding[];
  chunks: TextChunk[];
  eofMarkers: number;
  revisionsExamined: number;
}

export async function extractAllText(
  doc: PDFDocumentProxy,
  signal: AbortSignal,
  pageCap = 500,
): Promise<string[]> {
  const pages: string[] = [];
  const count = Math.min(doc.numPages, pageCap);
  for (let number = 1; number <= count; number += 1) {
    signal.throwIfAborted();
    try {
      const page = await doc.getPage(number);
      const content = await page.getTextContent();
      pages.push(
        content.items
          .map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : ' ') : ''))
          .join(''),
      );
      page.cleanup();
    } catch {
      pages.push('');
    }
  }
  return pages;
}

export async function analyzeHistory(
  bytes: Uint8Array,
  context: HistoryContext,
): Promise<HistoryAnalysis> {
  const started = context.now();
  const findings: Finding[] = [];
  const chunks: TextChunk[] = [];
  const eofMarkers = findAllMarkers(bytes, '%%EOF');
  const prevEntries = countPrevEntries(bytes);
  const revisions = eofMarkers.length;
  const done = (check: Partial<CheckCoverage>, revisionsExamined: number): HistoryAnalysis => ({
    check: {
      id: 'incremental_history',
      status: 'complete',
      ...check,
      durationMs: Math.round(context.now() - started),
    },
    findings,
    chunks,
    eofMarkers: revisions,
    revisionsExamined,
  });
  if (revisions <= 1) {
    return done(
      {
        status: 'not_applicable',
        reason: 'single_revision',
        detail: `${revisions} end-of-file marker, ${prevEntries} /Prev entries`,
      },
      0,
    );
  }
  const currentTokens = new Set(significantTokens(context.currentText));
  const maxRevisions = bytes.length > HISTORY_LARGE_FILE_BYTES ? 2 : HISTORY_MAX_REVISIONS;
  const deadline = started + HISTORY_TIMEOUT_MS;
  let examined = 0;
  let status: CheckCoverage['status'] = 'complete';
  let reason: string | undefined;
  // Newest earlier revision first; index revisions.length - 1 is the current file.
  for (let index = revisions - 2; index >= 0 && examined < maxRevisions; index -= 1) {
    if (context.signal.aborted) throw new AbortedError();
    if (context.now() > deadline) {
      status = 'incomplete';
      reason = 'time_budget';
      break;
    }
    if (context.linearized && index === 0) continue; // first-page hint section, part of the current file
    const end = eofMarkers[index]! + '%%EOF'.length;
    let opened;
    try {
      opened = await openPdf(bytes.subarray(0, end), context.env, {
        signal: context.signal,
        stopAtErrors: false,
      });
    } catch (error) {
      if (error instanceof AbortedError) throw error;
      examined += 1;
      continue; // an unreadable prefix is not a leak by itself
    }
    try {
      const pages = await extractAllText(opened.doc, context.signal);
      examined += 1;
      const revisionLabel = `revision ${index + 1} of ${revisions}`;
      pages.forEach((text, pageIndex) => {
        if (!text.trim()) return;
        const missing = significantTokens(text).filter((token) => !currentTokens.has(token));
        chunks.push({
          source: 'earlier_version',
          text,
          visibility: 'not_displayed',
          page: pageIndex + 1,
          label: revisionLabel,
        });
        if (missing.length === 0) return;
        const unique = [...new Set(missing)];
        const firstMissing = unique[0]!;
        const at = text.toLowerCase().indexOf(firstMissing);
        findings.push({
          id: context.nextId('incremental_history', 'earlier_version_text'),
          check: 'incremental_history',
          type: 'earlier_version_text',
          severity: 'risk',
          confidence: 'structural',
          title: `An earlier version of page ${pageIndex + 1} contains text that is no longer in the current version`,
          detail: `The file was saved incrementally; ${revisionLabel} is still inside it and can be restored by truncating the file. ${unique.length} word(s) or number(s) from that version are absent from the current page.`,
          page: pageIndex + 1,
          excerpt:
            at >= 0
              ? excerptAround(text, at, at + firstMissing.length)
              : unique.slice(0, 8).join(', '),
          source: revisionLabel,
        });
      });
    } finally {
      await opened.close();
    }
  }
  return done(
    {
      status,
      ...(reason ? { reason } : {}),
      detail: `${revisions} end-of-file markers, ${prevEntries} /Prev entries, ${examined} earlier revision(s) opened`,
    },
    examined,
  );
}
