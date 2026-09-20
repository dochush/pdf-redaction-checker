import type { CheckCoverage, CoverageStatement, Finding, ResultClass } from './types';

export const RESULT_LABELS: Record<ResultClass, string> = {
  risk_found: 'Risk found',
  not_found_in_scope: "No issue found within this check's coverage",
  unverified: 'Could not verify',
};

export const RESULT_SUMMARIES: Record<ResultClass, string> = {
  risk_found:
    'At least one check found content that a recipient could recover. Review each item below before sharing the file.',
  not_found_in_scope:
    'The checks that ran did not find recoverable text or leftover data. This covers only what is listed in the coverage statement; it is not a statement about the whole file.',
  unverified:
    'Some checks did not complete, so the result cannot be relied on. The coverage statement lists what was and was not examined.',
};

/** Precedence: any risk outranks an incomplete check, which outranks a clean result. */
export function classify(findings: Finding[], checks: CheckCoverage[]): ResultClass {
  if (findings.some((finding) => finding.severity === 'risk')) return 'risk_found';
  if (checks.some((check) => check.status === 'failed' || check.status === 'incomplete')) {
    return 'unverified';
  }
  return 'not_found_in_scope';
}

export const CHECK_LABELS: Record<CheckCoverage['id'], string> = {
  file: 'File identity (size, SHA-256)',
  document_structure: 'Document structure (version, encryption, signatures, IDs)',
  text_layer: 'Text layer per page (text, image-only, invisible layer)',
  hidden_text: 'Hidden text (under covers, invisible, outside the page)',
  annotations: 'Annotations (unapplied redactions, covers, comments, attachments)',
  metadata: 'Document information and XMP metadata',
  attachments: 'Embedded files',
  outline: 'Bookmarks',
  layers: 'Optional content layers',
  form_fields: 'Form field values',
  javascript: 'JavaScript actions',
  incremental_history: 'Earlier versions kept by incremental saves',
  search: 'Search for the terms you entered',
  pattern_scan: 'Built-in identifier patterns',
};

const SEVERITY_ORDER: Record<Finding['severity'], number> = { risk: 0, review: 1, info: 2 };

export function sortFindings(findings: Finding[]): Finding[] {
  return [...findings].sort(
    (a, b) =>
      SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
      (a.page ?? 0) - (b.page ?? 0) ||
      a.id.localeCompare(b.id),
  );
}

export function countBySeverity(findings: Finding[]): Record<Finding['severity'], number> {
  const counts = { risk: 0, review: 0, info: 0 };
  for (const finding of findings) counts[finding.severity] += 1;
  return counts;
}

/** The plain-text coverage statement. Same content as the JSON export, for pasting into notes. */
export function renderStatementText(statement: CoverageStatement): string {
  const lines: string[] = [];
  const counts = countBySeverity(statement.findings);
  lines.push(`PDF redaction check — coverage statement`);
  lines.push(`Result: ${RESULT_LABELS[statement.resultClass]}`);
  lines.push('');
  lines.push(`File: ${statement.file.name}`);
  lines.push(`Size: ${statement.file.bytes} bytes`);
  lines.push(`SHA-256: ${statement.file.sha256}`);
  lines.push(
    `Pages: ${statement.file.pageCount ?? 'unknown'}${
      statement.pagesRequested
        ? ` (checked ${statement.pagesRequested[0]}–${statement.pagesRequested[1]})`
        : ''
    }`,
  );
  if (statement.file.pdfVersion) lines.push(`PDF version: ${statement.file.pdfVersion}`);
  lines.push(`Encrypted: ${statement.file.encrypted ? 'yes' : 'no'}`);
  lines.push(`Checked: ${statement.startedAt} → ${statement.finishedAt}`);
  lines.push(
    `Tool: ${statement.tool.name} ${statement.tool.version} (${statement.tool.commit}), pdf.js ${statement.tool.pdfjsVersion}, ${statement.tool.url}`,
  );
  lines.push('');
  lines.push('Checks:');
  for (const check of statement.checks) {
    const coverage =
      check.pagesTotal !== undefined && check.pagesCovered !== undefined
        ? ` (${check.pagesCovered}/${check.pagesTotal} pages)`
        : '';
    const reason = check.reason ? ` — ${check.reason}` : '';
    const detail = check.detail ? `: ${check.detail}` : '';
    lines.push(`- ${CHECK_LABELS[check.id]}: ${check.status}${coverage}${reason}${detail}`);
  }
  lines.push('');
  lines.push(
    `Findings: ${counts.risk} risk, ${counts.review} needs review, ${counts.info} informational`,
  );
  for (const finding of sortFindings(statement.findings)) {
    const where = finding.page !== undefined ? ` (page ${finding.page})` : '';
    lines.push(`- [${finding.severity}] ${finding.title}${where}: ${finding.detail}`);
    if (finding.excerpt) lines.push(`    excerpt: ${finding.excerpt}`);
  }
  lines.push('');
  lines.push(
    `Search terms: ${statement.searchTerms.length ? statement.searchTerms.join(', ') : '(none)'}`,
  );
  lines.push(`Patterns: ${statement.patterns.length ? statement.patterns.join(', ') : '(none)'}`);
  lines.push('');
  lines.push('Limits of this check:');
  for (const limit of statement.limits) lines.push(`- ${limit}`);
  if (statement.diagnostics.pdfjsWarnings > 0) {
    lines.push(
      `- pdf.js reported ${statement.diagnostics.pdfjsWarnings} warning(s) while reading the file.`,
    );
  }
  if (statement.diagnostics.cancelled) lines.push('- The check was cancelled before it finished.');
  return `${lines.join('\n')}\n`;
}

export const STANDING_LIMITS: readonly string[] = [
  'Only the text layer and the file structure were examined. Pixels of scanned pages and images were not read (no OCR).',
  'A single parser (pdf.js) was used. Another reader may extract text differently.',
  'Leakage through glyph positions of the remaining text (Bland, Iyer and Levchenko, 2022) and inference from surrounding context are not detected.',
  'Contents of embedded files were not searched; only their presence and names are reported.',
  'Unreferenced objects, object streams and cross-reference streams are not exhaustively audited; earlier versions are found by truncating the file at previous end-of-file markers.',
  'Pattern matches (emails, phone numbers, identifiers) are heuristic and unverified.',
  'A clean result means the listed checks found nothing within their coverage; it is not a statement about content the checks cannot see.',
];
