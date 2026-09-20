// Messages exchanged with the scan worker. Compiled for both the page and the worker.
import type { PatternId } from './types';

export type ChunkSource =
  | 'page_text'
  | 'earlier_version'
  | 'metadata'
  | 'xmp'
  | 'annotation'
  | 'form_field'
  | 'outline'
  | 'attachment'
  | 'javascript';

export type ChunkVisibility = 'visible' | 'hidden' | 'not_displayed';

export interface TextChunk {
  source: ChunkSource;
  text: string;
  /** How the text reaches a reader: visible page text, hidden page text, or data never displayed. */
  visibility: ChunkVisibility;
  page?: number;
  /** Human-readable origin, e.g. "Author", "revision 1 of 2", "field client_name". */
  label?: string;
}

export interface ScanRequest {
  terms: string[];
  patterns: PatternId[];
  chunks: TextChunk[];
  /** Whole file, searched for literal term bytes (Latin-1 and UTF-16BE). Transferred, not copied. */
  rawBytes?: ArrayBuffer;
}

export interface ScanMatch {
  kind: 'term' | 'pattern';
  term?: string;
  pattern?: PatternId;
  matched: string;
  excerpt: string;
  source: ChunkSource;
  visibility: ChunkVisibility;
  page?: number;
  label?: string;
  /** True when a short numeric term matched the end of a longer digit run ("last 4 digits"). */
  partial?: boolean;
}

export interface RawMatch {
  term: string;
  encoding: 'latin1' | 'utf16be';
  offset: number;
}

export interface ScanResult {
  matches: ScanMatch[];
  rawMatches: RawMatch[];
  elapsedMs: number;
}

export type ScanWorkerRequest = { type: 'run'; id: number; request: ScanRequest };

export type ScanWorkerResponse =
  | { type: 'progress'; id: number; done: number; total: number }
  | { type: 'done'; id: number; result: ScanResult }
  | { type: 'error'; id: number; message: string };
