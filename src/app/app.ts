// The checker UI: options, drop zone, progress, results and export. Plain DOM, no framework.
import { version as pdfjsVersion } from 'pdfjs-dist';
import { PATTERN_LABELS } from '../core/patterns';
import {
  CHECK_LABELS,
  countBySeverity,
  renderStatementText,
  RESULT_LABELS,
  RESULT_SUMMARIES,
  sortFindings,
} from '../core/report';
import { analyzePdf } from '../core/run';
import { LARGE_PAGE_COUNT, MAX_FILE_BYTES } from '../core/thresholds';
import {
  PATTERN_IDS,
  type AnalysisOptions,
  type CoverageStatement,
  type Finding,
  type PatternId,
  type ProgressEvent,
  type Severity,
  type ToolInfo,
} from '../core/types';
import { clear, el } from './dom';
import { fileStem, formatBytes, formatDuration, shortCommit } from './format';
import {
  CONFIDENCE_LABELS,
  describeCheckStatus,
  GROUP_TITLES,
  PHASE_LABELS,
  SEVERITY_LABELS,
} from './labels';
import { createBrowserEnvironment } from './pdf-env.browser';
import { PreviewRenderer } from './preview';

export const TOOL_NAME = 'DocHush PDF Redaction Checker';
export const REPOSITORY_URL = 'https://github.com/dochush/pdf-redaction-checker';

export interface MountOptions {
  version: string;
  commit: string;
}

export interface CheckerHandle {
  destroy(): void;
}

interface LoadedFile {
  name: string;
  bytes: Uint8Array;
}

const RESULT_TONE: Record<CoverageStatement['resultClass'], string> = {
  risk_found: 'risk',
  not_found_in_scope: 'ok',
  unverified: 'unverified',
};

export function mountChecker(root: HTMLElement, options: MountOptions): CheckerHandle {
  const env = createBrowserEnvironment();
  const tool: ToolInfo = {
    name: TOOL_NAME,
    version: options.version,
    commit: options.commit,
    pdfjsVersion,
    url: REPOSITORY_URL,
  };

  let controller: AbortController | null = null;
  let current: LoadedFile | null = null;
  let lastPassword: string | undefined;
  let preview: PreviewRenderer | null = null;

  // ----- options -------------------------------------------------------------------------------
  const termsInput = el('textarea', {
    id: 'prc-terms',
    class: 'prc-textarea',
    rows: 3,
    placeholder: 'Jane Roe\n4111 1111 1111 1111',
    autocomplete: 'off',
    spellcheck: 'false',
  });
  const patternInputs = new Map<PatternId, HTMLInputElement>();
  const patternList = el(
    'div',
    { class: 'prc-checks' },
    PATTERN_IDS.map((id) => {
      const input = el('input', { type: 'checkbox', id: `prc-pattern-${id}`, checked: true });
      patternInputs.set(id, input);
      return el(
        'label',
        { class: 'prc-check', for: `prc-pattern-${id}` },
        input,
        PATTERN_LABELS[id],
      );
    }),
  );
  const excerptsInput = el('input', { type: 'checkbox', id: 'prc-excerpts' });
  const optionsFieldset = el(
    'fieldset',
    { class: 'prc-fieldset' },
    el('legend', { class: 'prc-legend' }, 'What to look for'),
    el(
      'div',
      { class: 'prc-field' },
      el(
        'label',
        { class: 'prc-label', for: 'prc-terms' },
        'Words or numbers that must be gone (one per line)',
      ),
      termsInput,
      el(
        'p',
        { class: 'prc-hint' },
        'Names, account or case numbers, addresses. Numbers match regardless of spacing; a short number also matches the last digits of a longer one.',
      ),
    ),
    el(
      'div',
      { class: 'prc-field' },
      el(
        'p',
        { class: 'prc-label', id: 'prc-patterns-label' },
        'Built-in patterns (heuristic, every match needs a human look)',
      ),
      patternList,
    ),
    el(
      'div',
      { class: 'prc-field' },
      el(
        'label',
        { class: 'prc-check', for: 'prc-excerpts' },
        excerptsInput,
        'Include surrounding text in excerpts',
      ),
      el(
        'p',
        { class: 'prc-hint' },
        'Off by default: findings and the exported statement quote only the matched value.',
      ),
    ),
  );
  patternList.setAttribute('role', 'group');
  patternList.setAttribute('aria-labelledby', 'prc-patterns-label');

  // ----- drop zone -----------------------------------------------------------------------------
  const fileInput = el('input', {
    type: 'file',
    id: 'prc-file',
    class: 'prc-visually-hidden',
    accept: 'application/pdf,.pdf',
  });
  const dropzone = el(
    'div',
    { class: 'prc-dropzone', 'data-state': 'idle' },
    fileInput,
    el(
      'label',
      { class: 'prc-dropzone-label', for: 'prc-file' },
      el('span', { class: 'prc-dropzone-title' }, 'Drop a redacted PDF here or choose a file'),
      el(
        'span',
        { class: 'prc-dropzone-hint' },
        `Checked in your browser. Nothing is uploaded. Files up to ${Math.round(MAX_FILE_BYTES / 1024 / 1024)} MB.`,
      ),
    ),
  );

  // ----- progress ------------------------------------------------------------------------------
  const progressMessage = el('p', { class: 'prc-progress-message' }, 'Starting');
  const progressBar = el('progress', { class: 'prc-progress-bar' });
  const cancelButton = el(
    'button',
    { type: 'button', class: 'prc-button prc-button--secondary' },
    'Cancel',
  );
  const progressPanel = el(
    'section',
    { class: 'prc-panel prc-progress', role: 'status', 'aria-live': 'polite', hidden: true },
    el('h2', { class: 'prc-panel-title' }, 'Checking'),
    progressMessage,
    progressBar,
    el('div', { class: 'prc-actions' }, cancelButton),
  );

  // ----- results -------------------------------------------------------------------------------
  const resultsPanel = el('section', { class: 'prc-results', hidden: true });

  root.classList.add('prc-root');
  root.dataset.state = 'idle';
  clear(root);
  root.append(
    el('section', { class: 'prc-panel prc-options' }, optionsFieldset),
    dropzone,
    progressPanel,
    resultsPanel,
  );

  // ----- behaviour -----------------------------------------------------------------------------
  const setState = (state: 'idle' | 'running' | 'done' | 'error') => {
    root.dataset.state = state;
    const running = state === 'running';
    optionsFieldset.disabled = running;
    fileInput.disabled = running;
    dropzone.dataset.state = running ? 'busy' : 'idle';
    progressPanel.hidden = !running;
    resultsPanel.hidden = state !== 'done' && state !== 'error';
  };

  const readOptions = (): AnalysisOptions => ({
    searchTerms: termsInput.value
      .split(/\r?\n/u)
      .map((term) => term.trim())
      .filter((term) => term.length > 0),
    patterns: PATTERN_IDS.filter((id) => patternInputs.get(id)?.checked),
    includeExcerpts: excerptsInput.checked,
    ...(lastPassword !== undefined ? { password: lastPassword } : {}),
  });

  const onProgress = (event: ProgressEvent) => {
    progressMessage.textContent = event.message || PHASE_LABELS[event.phase];
    if (event.pages && event.page !== undefined) {
      progressBar.max = event.pages;
      progressBar.value = event.page;
    } else {
      progressBar.removeAttribute('value');
    }
  };

  const requestPassword = async (incorrect: boolean): Promise<string | null> => {
    const answer = window.prompt(
      incorrect
        ? 'That password was not accepted. Enter the password for this PDF, or cancel to stop.'
        : 'This PDF is password-protected. Enter its password to check it. The password is used only in your browser.',
    );
    if (answer !== null) lastPassword = answer;
    return answer;
  };

  const confirmLargeDocument = async (pageCount: number): Promise<[number, number] | null> => {
    const suggested = `1-${Math.min(pageCount, LARGE_PAGE_COUNT)}`;
    const all = window.confirm(
      `This file has ${pageCount} pages. Checking every page can take a while.\n\nOK: check all pages.\nCancel: enter a page range instead.`,
    );
    if (all) return null;
    const range = parsePageRange(
      window.prompt(`Pages to check (for example ${suggested}):`, suggested),
      pageCount,
    );
    if (!range) {
      controller?.abort();
      return null;
    }
    return range;
  };

  async function start(file: LoadedFile) {
    controller?.abort();
    preview?.destroy();
    preview = null;
    current = file;
    controller = new AbortController();
    const { signal } = controller;
    clear(resultsPanel);
    onProgress({ phase: 'hashing', message: PHASE_LABELS.hashing });
    setState('running');
    try {
      const statement = await analyzePdf(
        { name: file.name, bytes: file.bytes },
        readOptions(),
        env,
        {
          signal,
          tool,
          onProgress,
          requestPassword,
          confirmLargeDocument,
        },
      );
      if (signal !== controller?.signal) return; // superseded by a newer run
      preview = new PreviewRenderer(file.bytes, env, lastPassword);
      renderResults(statement);
      setState('done');
    } catch (error) {
      if (signal !== controller?.signal) return;
      renderError(error);
      setState('error');
    }
  }

  const pickFile = async (file: File | undefined) => {
    if (!file) return;
    const bytes = new Uint8Array(await file.arrayBuffer());
    void start({ name: file.name, bytes });
  };

  fileInput.addEventListener('change', () => {
    void pickFile(fileInput.files?.[0]);
  });
  for (const type of ['dragenter', 'dragover']) {
    dropzone.addEventListener(type, (event) => {
      event.preventDefault();
      if (!fileInput.disabled) dropzone.classList.add('is-dragover');
    });
  }
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('is-dragover'));
  dropzone.addEventListener('drop', (event) => {
    event.preventDefault();
    dropzone.classList.remove('is-dragover');
    if (fileInput.disabled) return;
    void pickFile(event.dataTransfer?.files?.[0]);
  });
  cancelButton.addEventListener('click', () => controller?.abort());

  function reset() {
    controller?.abort();
    controller = null;
    preview?.destroy();
    preview = null;
    current = null;
    lastPassword = undefined;
    fileInput.value = '';
    clear(resultsPanel);
    setState('idle');
    fileInput.focus();
  }

  // ----- rendering -----------------------------------------------------------------------------
  function renderResults(statement: CoverageStatement) {
    const counts = countBySeverity(statement.findings);
    const tone = RESULT_TONE[statement.resultClass];
    const title = el(
      'h2',
      { class: 'prc-result-title', tabindex: -1 },
      RESULT_LABELS[statement.resultClass],
    );
    const banner = el(
      'article',
      { class: `prc-result prc-result--${tone}`, 'data-result-class': statement.resultClass },
      title,
      el('p', { class: 'prc-result-summary' }, RESULT_SUMMARIES[statement.resultClass]),
      el(
        'p',
        { class: 'prc-counts' },
        `${counts.risk} risk${counts.risk === 1 ? '' : 's'} · ${counts.review} need${counts.review === 1 ? 's' : ''} review · ${counts.info} informational`,
      ),
    );

    const file = statement.file;
    const durationMs = Date.parse(statement.finishedAt) - Date.parse(statement.startedAt);
    const facts: [string, string][] = [
      ['File', file.name],
      ['Size', formatBytes(file.bytes)],
      [
        'Pages',
        file.pageCount === null
          ? 'unknown'
          : `${file.pageCount}${statement.pagesRequested ? ` (checked ${statement.pagesRequested[0]}–${statement.pagesRequested[1]})` : ''}`,
      ],
      ['SHA-256', file.sha256],
      ...(file.pdfVersion ? ([['PDF version', file.pdfVersion]] as [string, string][]) : []),
      ['Encrypted', file.encrypted ? 'yes' : 'no'],
      ['Duration', Number.isFinite(durationMs) ? formatDuration(durationMs) : 'unknown'],
    ];
    const factList = el(
      'dl',
      { class: 'prc-facts' },
      facts.map(([label, value]) =>
        el(
          'div',
          { class: 'prc-fact' },
          el('dt', {}, label),
          el('dd', { class: label === 'SHA-256' ? 'prc-mono' : undefined }, value),
        ),
      ),
    );

    const groups = (['risk', 'review', 'info'] as Severity[]).map((severity) => {
      const findings = sortFindings(
        statement.findings.filter((finding) => finding.severity === severity),
      );
      if (findings.length === 0) return null;
      return el(
        'section',
        { class: `prc-group prc-group--${severity}` },
        el('h3', { class: 'prc-group-title' }, `${GROUP_TITLES[severity]} (${findings.length})`),
        el(
          'div',
          { class: 'prc-findings' },
          findings.map((finding) => renderFinding(finding)),
        ),
      );
    });

    const coverageTable = el(
      'table',
      { class: 'prc-coverage-table' },
      el(
        'thead',
        {},
        el(
          'tr',
          {},
          el('th', { scope: 'col' }, 'Check'),
          el('th', { scope: 'col' }, 'Status'),
          el('th', { scope: 'col' }, 'Coverage'),
          el('th', { scope: 'col' }, 'Notes'),
        ),
      ),
      el(
        'tbody',
        {},
        statement.checks.map((check) =>
          el(
            'tr',
            { 'data-check-id': check.id, 'data-check-status': check.status },
            el('th', { scope: 'row' }, CHECK_LABELS[check.id]),
            el('td', {}, describeCheckStatus(check)),
            el(
              'td',
              {},
              check.pagesTotal !== undefined && check.pagesCovered !== undefined
                ? `${check.pagesCovered}/${check.pagesTotal} pages`
                : '—',
            ),
            el('td', {}, check.detail ?? ''),
          ),
        ),
      ),
    );
    const coverage = el(
      'details',
      { class: 'prc-coverage', open: statement.resultClass !== 'risk_found' },
      el('summary', { class: 'prc-coverage-summary' }, 'Coverage statement: what was checked'),
      el('div', { class: 'prc-table-wrap' }, coverageTable),
    );

    const limits = el(
      'section',
      { class: 'prc-limits' },
      el('h3', { class: 'prc-group-title' }, 'What this check cannot prove'),
      el(
        'ul',
        {},
        statement.limits.map((limit) => el('li', {}, limit)),
      ),
      statement.diagnostics.pdfjsWarnings > 0
        ? el(
            'p',
            { class: 'prc-hint' },
            `pdf.js reported ${statement.diagnostics.pdfjsWarnings} warning(s) while reading the file; unusual structure may have affected the checks.`,
          )
        : null,
    );

    const statementText = renderStatementText(statement);
    const statementJson = `${JSON.stringify(statement, null, 2)}\n`;
    const stem = fileStem(file.name);
    const copyButton = el('button', { type: 'button', class: 'prc-button' }, 'Copy statement');
    copyButton.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(statementText);
        flash(copyButton, 'Copied');
      } catch {
        flash(copyButton, 'Copy failed; use download');
      }
    });
    const downloadText = el(
      'button',
      { type: 'button', class: 'prc-button' },
      'Download statement (.txt)',
    );
    downloadText.addEventListener('click', () =>
      download(`${stem}.redaction-check.txt`, statementText, 'text/plain;charset=utf-8'),
    );
    const downloadJson = el(
      'button',
      { type: 'button', class: 'prc-button' },
      'Download statement (.json)',
    );
    downloadJson.addEventListener('click', () =>
      download(`${stem}.redaction-check.json`, statementJson, 'application/json;charset=utf-8'),
    );
    const rerun = el(
      'button',
      { type: 'button', class: 'prc-button prc-button--secondary' },
      'Run again with current options',
    );
    rerun.addEventListener('click', () => {
      if (current) void start(current);
    });
    const another = el(
      'button',
      { type: 'button', class: 'prc-button prc-button--secondary' },
      'Check another file',
    );
    another.addEventListener('click', reset);

    clear(resultsPanel);
    const sections: (HTMLElement | null)[] = [
      banner,
      factList,
      ...groups,
      statement.findings.length === 0
        ? el('p', { class: 'prc-empty' }, 'No findings were produced by the checks that ran.')
        : null,
      coverage,
      limits,
      el(
        'div',
        { class: 'prc-actions prc-actions--wrap' },
        copyButton,
        downloadText,
        downloadJson,
        rerun,
        another,
      ),
      renderToolInfo(),
    ];
    resultsPanel.append(...sections.filter((section): section is HTMLElement => section !== null));
    title.focus({ preventScroll: false });
  }

  function renderFinding(finding: Finding): HTMLElement {
    const article = el(
      'article',
      {
        class: `prc-finding prc-finding--${finding.severity}`,
        'data-check': finding.check,
        'data-type': finding.type,
        'data-severity': finding.severity,
        'data-page': finding.page ?? undefined,
        'data-finding-id': finding.id,
      },
      el(
        'header',
        { class: 'prc-finding-header' },
        el(
          'span',
          { class: `prc-tag prc-tag--${finding.severity}` },
          SEVERITY_LABELS[finding.severity],
        ),
        el('h4', { class: 'prc-finding-title' }, finding.title),
        finding.page !== undefined
          ? el('span', { class: 'prc-where' }, `Page ${finding.page}`)
          : null,
      ),
      el('p', { class: 'prc-finding-detail' }, finding.detail),
      finding.excerpt ? el('pre', { class: 'prc-excerpt' }, finding.excerpt) : null,
      el(
        'p',
        { class: 'prc-finding-meta' },
        `${CONFIDENCE_LABELS[finding.confidence]} · ${CHECK_LABELS[finding.check]}${finding.source ? ` · ${finding.source}` : ''}`,
      ),
    );
    if (finding.page !== undefined) {
      const figure = el('figure', { class: 'prc-preview', hidden: true });
      const toggle = el(
        'button',
        { type: 'button', class: 'prc-button prc-button--small', 'aria-expanded': 'false' },
        `Show on page ${finding.page}`,
      );
      let rendered = false;
      toggle.addEventListener('click', async () => {
        const open = figure.hidden;
        figure.hidden = !open;
        toggle.setAttribute('aria-expanded', String(open));
        toggle.textContent = open ? 'Hide page' : `Show on page ${finding.page}`;
        if (open && !rendered && preview) {
          rendered = true;
          figure.append(el('figcaption', { class: 'prc-hint' }, 'Rendering'));
          try {
            const canvas = await preview.render(finding);
            canvas.className = 'prc-preview-canvas';
            canvas.setAttribute('role', 'img');
            canvas.setAttribute('aria-label', `Page ${finding.page} with the finding highlighted`);
            clear(figure);
            figure.append(
              canvas,
              el(
                'figcaption',
                { class: 'prc-hint' },
                finding.bbox
                  ? 'The highlighted rectangle marks the location of the finding.'
                  : `Page ${finding.page}; this finding has no single location.`,
              ),
            );
          } catch (error) {
            clear(figure);
            figure.append(
              el(
                'figcaption',
                { class: 'prc-hint' },
                `The page could not be rendered: ${error instanceof Error ? error.message : String(error)}`,
              ),
            );
          }
        }
      });
      article.append(el('div', { class: 'prc-actions' }, toggle), figure);
    }
    return article;
  }

  function renderError(error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    const another = el(
      'button',
      { type: 'button', class: 'prc-button prc-button--secondary' },
      'Check another file',
    );
    another.addEventListener('click', reset);
    clear(resultsPanel);
    resultsPanel.append(
      el(
        'article',
        { class: 'prc-result prc-result--unverified', 'data-result-class': 'unverified' },
        el('h2', { class: 'prc-result-title', tabindex: -1 }, RESULT_LABELS.unverified),
        el(
          'p',
          { class: 'prc-result-summary' },
          'The check stopped before it could produce a coverage statement, so nothing can be said about the file.',
        ),
        el('pre', { class: 'prc-excerpt' }, message),
      ),
      el('div', { class: 'prc-actions' }, another),
      renderToolInfo(),
    );
    resultsPanel.querySelector<HTMLElement>('.prc-result-title')?.focus();
  }

  function renderToolInfo(): HTMLElement {
    return el(
      'p',
      { class: 'prc-toolinfo' },
      `${TOOL_NAME} ${tool.version} (${shortCommit(tool.commit)}) · pdf.js ${pdfjsVersion} · `,
      el('a', { href: REPOSITORY_URL, rel: 'noopener' }, 'Source and issue tracker'),
    );
  }

  setState('idle');
  return {
    destroy() {
      controller?.abort();
      preview?.destroy();
      clear(root);
    },
  };
}

function parsePageRange(answer: string | null, pageCount: number): [number, number] | null {
  if (answer === null) return null;
  const match = /^\s*(\d+)\s*(?:[-–]|to)?\s*(\d*)\s*$/u.exec(answer);
  if (!match) return null;
  const first = Math.min(pageCount, Math.max(1, Number(match[1])));
  const second = match[2] ? Math.min(pageCount, Math.max(1, Number(match[2]))) : first;
  return [Math.min(first, second), Math.max(first, second)];
}

function download(name: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = el('a', { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5_000);
}

function flash(button: HTMLButtonElement, text: string) {
  const original = button.textContent;
  button.textContent = text;
  setTimeout(() => {
    button.textContent = original;
  }, 2_000);
}
