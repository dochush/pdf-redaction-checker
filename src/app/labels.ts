import type { CheckCoverage, Confidence, ProgressPhase, Severity } from '../core/types';

export const CONFIDENCE_LABELS: Record<Confidence, string> = {
  rendered: 'Seen in the rendered page',
  structural: 'Read from the file structure',
  pattern: 'Pattern match, unverified',
  literal: 'Exact match',
};

export const SEVERITY_LABELS: Record<Severity, string> = {
  risk: 'Risk',
  review: 'Needs review',
  info: 'Information',
};

export const GROUP_TITLES: Record<Severity, string> = {
  risk: 'Risks',
  review: 'Needs review',
  info: 'Information',
};

export const STATUS_LABELS: Record<CheckCoverage['status'], string> = {
  complete: 'Complete',
  incomplete: 'Incomplete',
  failed: 'Failed',
  not_applicable: 'Not applicable',
};

const REASON_LABELS: Record<string, string> = {
  page_range: 'only the requested pages were checked',
  render_incomplete: 'some pages did not render',
  render_timeout: 'rendering timed out',
  cancelled: 'cancelled',
  not_run: 'did not run',
  file_too_large: 'the file is too large to open',
  password_required: 'a password is needed',
  parse_error: 'the file could not be parsed',
  timeout: 'time budget exceeded',
  time_budget: 'time budget exceeded',
  exception: 'an error occurred',
  no_terms: 'no search terms were entered',
  no_patterns: 'no patterns were selected',
  single_revision: 'the file has a single revision',
  xfa_not_supported: 'XFA form data is not parsed',
};

export function describeCheckStatus(check: CheckCoverage): string {
  const reason = check.reason
    ? (REASON_LABELS[check.reason] ?? check.reason.replace(/_/gu, ' '))
    : undefined;
  return reason ? `${STATUS_LABELS[check.status]} (${reason})` : STATUS_LABELS[check.status];
}

export const PHASE_LABELS: Record<ProgressPhase, string> = {
  hashing: 'Computing the file fingerprint',
  opening: 'Opening the PDF',
  document: 'Reading document-level data',
  pages: 'Checking pages',
  history: 'Looking for earlier versions',
  search: 'Searching terms and patterns',
  done: 'Done',
};
