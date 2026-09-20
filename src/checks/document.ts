// Document-level checks: metadata, attachments, bookmarks, layers, form fields, JavaScript and
// structure. Every sub-check records its own coverage entry so a failure in one cannot be hidden
// by the success of another.
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { TextChunk } from '../core/scan-protocol';
import type { CheckCoverage, CheckId, Finding } from '../core/types';

export interface OptionalContentLike {
  isVisible(group: unknown): boolean;
  getGroup(id: string): { name?: string | null } | null | undefined;
  [Symbol.iterator](): Iterator<[string, { name?: string | null; visible?: boolean }]>;
}

export interface DocumentInfo {
  PDFFormatVersion?: string;
  EncryptFilterName?: string | null;
  IsLinearized?: boolean;
  IsAcroFormPresent?: boolean;
  IsXFAPresent?: boolean;
  IsSignaturesPresent?: boolean;
  Title?: string;
  Author?: string;
  Subject?: string;
  Keywords?: string;
  Creator?: string;
  Producer?: string;
  CreationDate?: string;
  ModDate?: string;
  Custom?: Map<string, unknown> | Record<string, unknown>;
}

export interface DocumentAnalysis {
  checks: CheckCoverage[];
  findings: Finding[];
  chunks: TextChunk[];
  info: DocumentInfo;
  ocConfig: OptionalContentLike | null;
  hiddenLayerNames: string[];
}

export interface DocumentCheckContext {
  now(): number;
  nextId(check: CheckId, type: string): string;
  signal: AbortSignal;
}

const entries = (value: unknown): [string, unknown][] => {
  if (!value) return [];
  if (value instanceof Map) return [...value.entries()].map(([k, v]) => [String(k), v]);
  if (typeof value === 'object') return Object.entries(value as Record<string, unknown>);
  return [];
};

const asText = (value: unknown): string => {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(asText).join(', ');
  if (value && typeof value === 'object' && 'str' in value)
    return asText((value as { str: unknown }).str);
  return '';
};

const clip = (text: string, max = 160): string =>
  text.length > max ? `${text.slice(0, max)}…` : text;

export async function analyzeDocument(
  doc: PDFDocumentProxy,
  context: DocumentCheckContext,
): Promise<DocumentAnalysis> {
  const checks: CheckCoverage[] = [];
  const findings: Finding[] = [];
  const chunks: TextChunk[] = [];
  let info: DocumentInfo = {};
  let ocConfig: OptionalContentLike | null = null;
  const hiddenLayerNames: string[] = [];

  async function run(id: CheckId, body: () => Promise<Partial<CheckCoverage> | void>) {
    const started = context.now();
    try {
      context.signal.throwIfAborted();
      const extra = (await body()) ?? {};
      checks.push({
        id,
        status: 'complete',
        ...extra,
        durationMs: Math.round(context.now() - started),
      });
    } catch (error) {
      if (context.signal.aborted) throw error;
      checks.push({
        id,
        status: 'failed',
        reason: 'exception',
        detail: error instanceof Error ? error.message : String(error),
        durationMs: Math.round(context.now() - started),
      });
    }
  }

  await run('metadata', async () => {
    const result = await doc.getMetadata();
    info = (result.info ?? {}) as DocumentInfo;
    const fields: [string, string][] = [];
    for (const key of [
      'Title',
      'Author',
      'Subject',
      'Keywords',
      'Creator',
      'Producer',
      'CreationDate',
      'ModDate',
    ] as const) {
      const value = asText(info[key]);
      if (value) fields.push([key, value]);
    }
    for (const [key, value] of entries(info.Custom)) {
      const text = asText(value);
      if (text) fields.push([key, text]);
    }
    if (fields.length > 0) {
      findings.push({
        id: context.nextId('metadata', 'document_info'),
        check: 'metadata',
        type: 'document_info',
        severity: 'review',
        confidence: 'structural',
        title: 'Document information fields are present',
        detail:
          'These fields travel with the file and are shown by most readers. Confirm that none of them names a person, a matter or a source you removed from the pages.',
        excerpt: clip(fields.map(([key, value]) => `${key}: ${value}`).join(' · '), 240),
        source: 'Info dictionary',
      });
      for (const [key, value] of fields) {
        chunks.push({ source: 'metadata', text: value, visibility: 'not_displayed', label: key });
      }
    }
    const metadata = result.metadata as {
      getRaw?: () => string;
      [Symbol.iterator]?: () => Iterator<[string, unknown]>;
    } | null;
    const raw = metadata?.getRaw?.();
    if (typeof raw === 'string' && raw.trim().length > 0) {
      const parsed: string[] = [];
      if (metadata && typeof metadata[Symbol.iterator] === 'function') {
        for (const [key, value] of metadata as Iterable<[string, unknown]>) {
          const text = asText(value);
          if (text) parsed.push(`${key}: ${text}`);
        }
      }
      findings.push({
        id: context.nextId('metadata', 'xmp_metadata'),
        check: 'metadata',
        type: 'xmp_metadata',
        severity: 'review',
        confidence: 'structural',
        title: 'XMP metadata stream is present',
        detail:
          'The XMP packet can carry authors, titles, keywords and editing history from the original document, independently of the visible pages.',
        excerpt: clip(parsed.length ? parsed.join(' · ') : `${raw.length} characters of XMP`, 240),
        source: 'XMP',
      });
      chunks.push({ source: 'xmp', text: raw, visibility: 'not_displayed', label: 'XMP packet' });
    }
  });

  await run('attachments', async () => {
    const attachments = await doc.getAttachments();
    const list = entries(attachments);
    for (const [key, value] of list) {
      const item = value as { filename?: string; description?: string; content?: Uint8Array };
      const name = item.filename || key;
      const size = item.content?.length;
      findings.push({
        id: context.nextId('attachments', 'embedded_file'),
        check: 'attachments',
        type: 'embedded_file',
        severity: 'risk',
        confidence: 'structural',
        title: `Embedded file "${name}"`,
        detail: `The file carries an attachment${size !== undefined ? ` of ${size} bytes` : ''}${
          item.description ? ` described as "${item.description}"` : ''
        }. Attachments are copied unchanged by most redaction tools; their contents were not searched.`,
        source: 'EmbeddedFiles name tree',
      });
      chunks.push({
        source: 'attachment',
        text: [name, item.description ?? ''].join(' '),
        visibility: 'not_displayed',
        label: `attachment ${name}`,
      });
    }
    return { detail: `${list.length} embedded file(s)` };
  });

  await run('outline', async () => {
    const outline = await doc.getOutline();
    const titles: string[] = [];
    const walk = (
      items: { title: string; items?: unknown[] }[] | null | undefined,
      depth: number,
    ) => {
      if (!items || depth > 12) return;
      for (const item of items) {
        if (item.title) titles.push(item.title);
        walk(item.items as { title: string; items?: unknown[] }[], depth + 1);
      }
    };
    walk(outline as { title: string; items?: unknown[] }[] | null, 0);
    if (titles.length > 0) {
      findings.push({
        id: context.nextId('outline', 'outline_titles'),
        check: 'outline',
        type: 'outline_titles',
        severity: 'review',
        confidence: 'structural',
        title: `${titles.length} bookmark title(s)`,
        detail:
          'Bookmarks are stored outside the page content and keep their original wording after page redaction.',
        excerpt: clip(titles.join(' · '), 240),
        source: 'Outlines',
      });
      chunks.push({
        source: 'outline',
        text: titles.join('\n'),
        visibility: 'not_displayed',
        label: 'bookmarks',
      });
    }
    return { detail: `${titles.length} title(s)` };
  });

  await run('layers', async () => {
    const config = (await doc.getOptionalContentConfig({
      intent: 'display',
    })) as unknown as OptionalContentLike | null;
    ocConfig = config;
    const groups: { id: string; name: string; visible: boolean }[] = [];
    if (config && typeof config[Symbol.iterator] === 'function') {
      for (const [id, group] of config) {
        const visible =
          typeof group.visible === 'boolean'
            ? group.visible
            : config.isVisible({ type: 'OCG', id });
        groups.push({ id, name: group.name ?? id, visible });
      }
    }
    const hidden = groups.filter((group) => !group.visible);
    hiddenLayerNames.push(...hidden.map((group) => group.name));
    if (hidden.length > 0) {
      findings.push({
        id: context.nextId('layers', 'hidden_layers_present'),
        check: 'layers',
        type: 'hidden_layers_present',
        severity: 'review',
        confidence: 'structural',
        title: `${hidden.length} optional content layer(s) hidden by default`,
        detail:
          'Hidden layers are not drawn, but their content stays in the file and any reader can switch them on. Text found inside a hidden layer is reported separately as a risk.',
        excerpt: clip(hidden.map((group) => group.name).join(' · '), 200),
        source: 'OCProperties',
      });
    }
    return { detail: `${groups.length} layer(s), ${hidden.length} hidden` };
  });

  await run('form_fields', async () => {
    const xfa = doc.isPureXfa || info.IsXFAPresent === true;
    const fields = entries(await doc.getFieldObjects());
    let withValues = 0;
    for (const [name, list] of fields) {
      for (const field of list as {
        value?: unknown;
        defaultValue?: unknown;
        type?: string;
        page?: number;
      }[]) {
        const value = asText(field.value);
        const defaultValue = asText(field.defaultValue);
        const text = value || defaultValue;
        if (!text) continue;
        withValues += 1;
        findings.push({
          id: context.nextId('form_fields', 'form_field_value'),
          check: 'form_fields',
          type: 'form_field_value',
          severity: 'review',
          confidence: 'structural',
          title: `Form field "${name}" holds a value`,
          detail:
            'Field values are stored separately from the page content. Redacting the drawn text does not clear the value, which readers can display or export.',
          excerpt: clip(text, 160),
          source: `${field.type ?? 'field'} ${name}`,
          ...(typeof field.page === 'number' && field.page >= 0 ? { page: field.page + 1 } : {}),
        });
        chunks.push({
          source: 'form_field',
          text,
          visibility: 'not_displayed',
          label: `field ${name}`,
        });
      }
    }
    if (xfa) {
      findings.push({
        id: context.nextId('form_fields', 'xfa_form'),
        check: 'form_fields',
        type: 'xfa_form',
        severity: 'review',
        confidence: 'structural',
        title: 'XFA form data is present',
        detail:
          'XFA forms are not parsed by this checker. Their data packets may hold values that do not appear on the rendered pages.',
        source: 'AcroForm/XFA',
      });
      return {
        status: 'incomplete',
        reason: 'xfa_not_supported',
        detail: `${withValues} field value(s) read; XFA packets not parsed`,
      };
    }
    return { detail: `${withValues} field value(s)` };
  });

  await run('javascript', async () => {
    const scripts: string[] = [];
    for (const [key, value] of entries(await doc.getJSActions())) {
      const code = Array.isArray(value) ? value.map(asText).join('\n') : asText(value);
      if (code) scripts.push(`${key}: ${code}`);
    }
    const openAction = await doc.getOpenAction();
    const openEntries = entries(openAction);
    if (openEntries.length && !scripts.some((script) => script.startsWith('OpenAction'))) {
      const action = openEntries.find(([key]) => key === 'action')?.[1];
      if (typeof action === 'string' && action !== 'GoTo') scripts.push(`OpenAction: ${action}`);
    }
    if (scripts.length > 0) {
      findings.push({
        id: context.nextId('javascript', 'document_javascript'),
        check: 'javascript',
        type: 'document_javascript',
        severity: 'review',
        confidence: 'structural',
        title: `${scripts.length} JavaScript action(s) in the document`,
        detail:
          'Scripts run in readers that allow them and can contain names, values or logic from the original document.',
        excerpt: clip(scripts.join(' · '), 200),
        source: 'Names/JavaScript, OpenAction',
      });
      chunks.push({
        source: 'javascript',
        text: scripts.join('\n'),
        visibility: 'not_displayed',
        label: 'document scripts',
      });
    }
    return { detail: `${scripts.length} action(s)` };
  });

  await run('document_structure', async () => {
    const details: string[] = [];
    if (info.PDFFormatVersion) details.push(`PDF ${info.PDFFormatVersion}`);
    if (info.IsLinearized) details.push('linearized');
    if (info.EncryptFilterName) details.push(`encrypted (${info.EncryptFilterName})`);
    if (info.IsSignaturesPresent) {
      details.push('signatures present');
      findings.push({
        id: context.nextId('document_structure', 'digital_signature_present'),
        check: 'document_structure',
        type: 'digital_signature_present',
        severity: 'info',
        confidence: 'structural',
        title: 'Digital signature objects are present',
        detail:
          'A redacted copy that still carries signature objects was probably saved incrementally on top of the signed file; the signed revision may be recoverable.',
        source: 'AcroForm signature fields',
      });
    }
    const fingerprints = doc.fingerprints;
    if (fingerprints[1]) {
      details.push('modified document ID');
      findings.push({
        id: context.nextId('document_structure', 'modified_document_id'),
        check: 'document_structure',
        type: 'modified_document_id',
        severity: 'info',
        confidence: 'structural',
        title: 'The file identifier shows the document was modified after creation',
        detail:
          'The second /ID entry differs from the first, which is normal for edited files and consistent with an incremental save.',
        source: 'trailer /ID',
      });
    }
    return { detail: details.join(', ') || 'no notable properties' };
  });

  return { checks, findings, chunks, info, ocConfig, hiddenLayerNames };
}
