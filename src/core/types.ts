// Result model shared by the analysis, the UI, the scan worker and the exported statement.
// Keep this file free of DOM and Node dependencies: it is compiled for the worker too.

export type CheckId =
  | 'file'
  | 'document_structure'
  | 'text_layer'
  | 'hidden_text'
  | 'annotations'
  | 'metadata'
  | 'attachments'
  | 'outline'
  | 'layers'
  | 'form_fields'
  | 'javascript'
  | 'incremental_history'
  | 'search'
  | 'pattern_scan';

export const CHECK_IDS: readonly CheckId[] = [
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
];

export type CheckStatus = 'complete' | 'incomplete' | 'failed' | 'not_applicable';

export type Severity = 'risk' | 'review' | 'info';

export type Confidence = 'rendered' | 'structural' | 'pattern' | 'literal';

// The three result classes defined by the product documentation. Nothing else may be reported.
export type ResultClass = 'risk_found' | 'not_found_in_scope' | 'unverified';

export interface CheckCoverage {
  id: CheckId;
  status: CheckStatus;
  reason?: string;
  detail?: string;
  pagesCovered?: number;
  pagesTotal?: number;
  durationMs: number;
}

export interface Finding {
  id: string;
  check: CheckId;
  type: string;
  severity: Severity;
  confidence: Confidence;
  title: string;
  detail: string;
  page?: number;
  /** PDF user-space rectangle [x0, y0, x1, y1] when the finding has a location on the page. */
  bbox?: [number, number, number, number];
  excerpt?: string;
  source?: string;
}

export interface FileSummary {
  name: string;
  bytes: number;
  sha256: string;
  pageCount: number | null;
  pdfVersion?: string;
  encrypted: boolean;
  linearized?: boolean;
  fingerprints?: (string | null)[];
}

export interface ToolInfo {
  name: string;
  version: string;
  commit: string;
  pdfjsVersion: string;
  url: string;
}

export interface Diagnostics {
  pdfjsWarnings: number;
  cancelled: boolean;
}

export interface CoverageStatement {
  schemaVersion: 1;
  tool: ToolInfo;
  file: FileSummary;
  startedAt: string;
  finishedAt: string;
  resultClass: ResultClass;
  checks: CheckCoverage[];
  findings: Finding[];
  searchTerms: string[];
  patterns: PatternId[];
  pagesRequested: [number, number] | null;
  limits: string[];
  diagnostics: Diagnostics;
}

export type PatternId = 'email' | 'phone' | 'ssn' | 'card' | 'iban';

export const PATTERN_IDS: readonly PatternId[] = ['email', 'phone', 'ssn', 'card', 'iban'];

export interface AnalysisOptions {
  searchTerms: string[];
  patterns: PatternId[];
  includeExcerpts: boolean;
  pageRange?: [number, number];
  password?: string;
}

export type ProgressPhase =
  'hashing' | 'opening' | 'document' | 'pages' | 'history' | 'search' | 'done';

export interface ProgressEvent {
  phase: ProgressPhase;
  message: string;
  page?: number;
  pages?: number;
}
