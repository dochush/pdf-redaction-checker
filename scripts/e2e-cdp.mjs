#!/usr/bin/env node
// End-to-end check of the built checker in headless Chrome over the DevTools Protocol. No test
// framework and no browser driver: Node's WebSocket talks to Chrome directly.
//
//   node scripts/e2e-cdp.mjs [--url http://127.0.0.1:4173/] [--out artifacts/e2e] [--chrome <path>] [--only <fixture>]
//
// For every fixture the script loads the page, enters the standard search terms, selects the file
// through the real <input type="file">, waits for the result and compares the result class,
// the findings and the coverage statuses with fixtures/expected.json. It also asserts that every
// network request stays on the page's origin, that no console errors occur, that the page has no
// horizontal overflow at 1440/360/320 px, and that the visible text uses no forbidden wording.
import { execSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const args = parseArgs(process.argv.slice(2));
const pageUrl = args.url ?? 'http://127.0.0.1:4173/';
const origin = new URL(pageUrl).origin;
const outDir = path.resolve(root, args.out ?? 'artifacts/e2e');
const only = args.only;
const expected = JSON.parse(readFileSync(path.join(root, 'fixtures/expected.json'), 'utf8'));
const SEARCH_TERMS = ['Jane Roe', '4111 1111 1111 1111'];
const BANNED = [
  /\bsafe\b/iu,
  /\b100\s?%/u,
  /\bcertif(?:ied|ies|y|ying)\b/iu,
  /\bcompliant\b/iu,
  /\bzero[\s-]*leak/iu,
  /\bguarantee/iu,
  /\bcertificat/iu,
  /\bno\s+PII\b/iu,
];
const SCREENSHOTS = {
  'cover-rect-content.pdf': [
    { width: 1440, mobile: false },
    { width: 360, mobile: true },
  ],
  'clean-text.pdf': [{ width: 1440, mobile: false }],
  'white-text.pdf': [{ width: 320, mobile: true }],
  'encrypted-user-password.pdf': [{ width: 1440, mobile: false }],
};

function parseArgs(argv) {
  const out = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[index + 1];
      if (next && !next.startsWith('--')) {
        out[key] = next;
        index += 1;
      } else out[key] = true;
    }
  }
  return out;
}

function findChrome() {
  const candidates =
    process.platform === 'darwin'
      ? [
          '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
          '/Applications/Chromium.app/Contents/MacOS/Chromium',
        ]
      : process.platform === 'win32'
        ? [
            'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
            'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
          ]
        : ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'];
  for (const candidate of candidates) {
    if (path.isAbsolute(candidate)) {
      if (existsSync(candidate)) return candidate;
    } else {
      try {
        const resolved = execSync(`command -v ${candidate}`, {
          stdio: ['ignore', 'pipe', 'ignore'],
        })
          .toString()
          .trim();
        if (resolved) return resolved;
      } catch {
        /* try the next candidate */
      }
    }
  }
  throw new Error('Chrome not found; pass --chrome <path> or set CHROME_PATH');
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class Cdp {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 0;
    this.pending = new Map();
    this.listeners = new Map();
    socket.onmessage = (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id !== undefined) {
        const entry = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (!entry) return;
        if (message.error) entry.reject(new Error(`${message.error.message} (${entry.method})`));
        else entry.resolve(message.result);
      } else {
        for (const listener of this.listeners.get(message.method) ?? []) listener(message.params);
      }
    };
  }

  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      this.nextId += 1;
      this.pending.set(this.nextId, { resolve, reject, method });
      this.socket.send(JSON.stringify({ id: this.nextId, method, params }));
    });
  }

  on(method, listener) {
    const list = this.listeners.get(method) ?? [];
    list.push(listener);
    this.listeners.set(method, list);
  }

  once(method) {
    return new Promise((resolve) => {
      const listener = (params) => {
        this.listeners.set(
          method,
          (this.listeners.get(method) ?? []).filter((entry) => entry !== listener),
        );
        resolve(params);
      };
      this.on(method, listener);
    });
  }
}

async function connect(port) {
  const deadline = Date.now() + 20_000;
  for (;;) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json`);
      const targets = await response.json();
      const page = targets.find((target) => target.type === 'page');
      if (page) {
        return await new Promise((resolve, reject) => {
          const socket = new WebSocket(page.webSocketDebuggerUrl);
          socket.onopen = () => resolve(new Cdp(socket));
          socket.onerror = () => reject(new Error('WebSocket connection to Chrome failed'));
        });
      }
    } catch {
      /* Chrome is still starting */
    }
    if (Date.now() > deadline) throw new Error('Chrome did not expose a page target in time');
    await sleep(200);
  }
}

async function main() {
  mkdirSync(outDir, { recursive: true });
  const chromePath = args.chrome ?? process.env.CHROME_PATH ?? findChrome();
  const port = 9300 + Math.floor(Math.random() * 400);
  const profile = mkdtempSync(path.join(os.tmpdir(), 'prc-cdp-'));
  const chrome = spawn(
    chromePath,
    [
      '--headless=new',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--hide-scrollbars',
      '--force-device-scale-factor=1',
      '--window-size=1440,1000',
      'about:blank',
    ],
    { stdio: 'ignore' },
  );
  const exited = new Promise((resolve) => chrome.on('exit', resolve));
  const watchdog = setTimeout(() => {
    console.error('e2e: watchdog fired after 10 minutes');
    chrome.kill('SIGKILL');
    process.exit(2);
  }, 10 * 60_000);
  watchdog.unref();

  const report = {
    url: pageUrl,
    startedAt: new Date().toISOString(),
    chrome: chromePath,
    fixtures: [],
    screenshots: [],
    failures: [],
  };
  try {
    const cdp = await connect(port);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable');
    await cdp.send('Log.enable');

    let requests = [];
    let consoleErrors = [];
    cdp.on('Network.requestWillBeSent', (params) => requests.push(params.request.url));
    cdp.on('Runtime.exceptionThrown', (params) =>
      consoleErrors.push(
        params.exceptionDetails.text + ' ' + (params.exceptionDetails.exception?.description ?? ''),
      ),
    );
    cdp.on('Log.entryAdded', (params) => {
      if (params.entry.level === 'error' && !/favicon\.ico/u.test(params.entry.url ?? ''))
        consoleErrors.push(`${params.entry.source}: ${params.entry.text}`);
    });
    cdp.on('Runtime.consoleAPICalled', (params) => {
      if (params.type === 'error')
        consoleErrors.push(params.args.map((arg) => arg.value ?? arg.description).join(' '));
    });

    const evaluate = async (expression) => {
      const result = await cdp.send('Runtime.evaluate', {
        expression,
        returnByValue: true,
        awaitPromise: true,
      });
      if (result.exceptionDetails) {
        throw new Error(
          `${result.exceptionDetails.text} ${result.exceptionDetails.exception?.description ?? ''}`,
        );
      }
      return result.result.value;
    };
    const waitFor = async (expression, timeoutMs, label) => {
      const started = Date.now();
      for (;;) {
        const value = await evaluate(expression);
        if (value) return value;
        if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${label}`);
        await sleep(100);
      }
    };
    const setViewport = (width, mobile) =>
      cdp.send('Emulation.setDeviceMetricsOverride', {
        width,
        height: mobile ? 800 : 1000,
        deviceScaleFactor: 1,
        mobile,
      });
    const navigate = async () => {
      const loaded = cdp.once('Page.loadEventFired');
      await cdp.send('Page.navigate', { url: pageUrl });
      await loaded;
      await waitFor("Boolean(document.querySelector('#prc-file'))", 15_000, 'the checker to mount');
    };
    const screenshot = async (name) => {
      const height = await evaluate('document.documentElement.scrollHeight');
      const width = await evaluate('window.innerWidth');
      const mobile = width < 700;
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width,
        height: Math.min(height, 12_000),
        deviceScaleFactor: 1,
        mobile,
      });
      const { data } = await cdp.send('Page.captureScreenshot', {
        format: 'png',
        captureBeyondViewport: true,
      });
      const file = path.join(outDir, name);
      writeFileSync(file, Buffer.from(data, 'base64'));
      report.screenshots.push(path.relative(root, file));
      await setViewport(width, mobile);
    };

    // Idle state at desktop and mobile widths.
    for (const { width, mobile } of [
      { width: 1440, mobile: false },
      { width: 360, mobile: true },
    ]) {
      await setViewport(width, mobile);
      await navigate();
      const overflow = await evaluate(
        'document.documentElement.scrollWidth > document.documentElement.clientWidth',
      );
      if (overflow) report.failures.push(`idle page overflows horizontally at ${width}px`);
      await screenshot(`idle-${width}.png`);
    }

    const names = Object.keys(expected).filter((name) => !only || name === only);
    for (const name of names) {
      const want = expected[name];
      const shots = SCREENSHOTS[name] ?? [{ width: 1440, mobile: false }];
      for (const [index, shot] of shots.entries()) {
        const started = Date.now();
        requests = [];
        consoleErrors = [];
        await setViewport(shot.width, shot.mobile);
        await navigate();
        const password = want.options?.password;
        await evaluate(`(() => {
          window.prompt = () => ${password === undefined ? 'null' : JSON.stringify(password)};
          window.confirm = () => true;
          const terms = document.querySelector('#prc-terms');
          terms.value = ${JSON.stringify(SEARCH_TERMS.join('\n'))};
          terms.dispatchEvent(new Event('input', { bubbles: true }));
          for (const box of document.querySelectorAll('.prc-checks input[type=checkbox]')) box.checked = true;
          document.querySelector('#prc-excerpts').checked = false;
          return true;
        })()`);
        const { root: documentNode } = await cdp.send('DOM.getDocument', { depth: 1 });
        const { nodeId } = await cdp.send('DOM.querySelector', {
          nodeId: documentNode.nodeId,
          selector: '#prc-file',
        });
        await cdp.send('DOM.setFileInputFiles', {
          nodeId,
          files: [path.join(root, 'fixtures', name)],
        });
        await waitFor(
          "['done','error'].includes(document.querySelector('.prc-root')?.dataset.state)",
          90_000,
          `${name} to finish`,
        );
        const observed = await evaluate(`(() => {
          const rootNode = document.querySelector('.prc-root');
          return {
            state: rootNode.dataset.state,
            resultClass: document.querySelector('[data-result-class]')?.dataset.resultClass ?? null,
            title: document.querySelector('.prc-result-title')?.textContent ?? '',
            findings: [...document.querySelectorAll('.prc-finding')].map((node) => ({ check: node.dataset.check, type: node.dataset.type, severity: node.dataset.severity, page: node.dataset.page ?? '' })),
            checks: Object.fromEntries([...document.querySelectorAll('tr[data-check-id]')].map((row) => [row.dataset.checkId, row.dataset.checkStatus])),
            toolInfo: document.querySelector('.prc-toolinfo')?.textContent ?? '',
            overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
            text: document.body.innerText,
            hasCopy: [...document.querySelectorAll('button')].some((button) => button.textContent === 'Copy statement'),
            hasDownloads: [...document.querySelectorAll('button')].filter((button) => button.textContent.startsWith('Download statement')).length,
          };
        })()`);
        const key = (finding) =>
          `${finding.check}|${finding.type}|${finding.severity}|${finding.page ?? ''}`;
        const wantKeys = want.findings
          .map((finding) => key({ ...finding, page: finding.page ?? '' }))
          .sort();
        const gotKeys = observed.findings.map(key).sort();
        const missing = wantKeys.filter((entry) => !gotKeys.includes(entry));
        const unexpected = gotKeys.filter((entry) => !wantKeys.includes(entry));
        const fallback = (want.checks['*'] ?? 'complete').split(':')[0];
        const statusMismatches = Object.entries(observed.checks)
          .filter(([id, status]) => status !== (want.checks[id] ?? fallback).split(':')[0])
          .map(
            ([id, status]) =>
              `${id}: ${status} (expected ${(want.checks[id] ?? fallback).split(':')[0]})`,
          );
        const bannedHits = BANNED.filter((pattern) => pattern.test(observed.text)).map(
          (pattern) => pattern.source,
        );
        const foreign = requests.filter(
          (request) => !request.startsWith(origin) && !request.startsWith('data:'),
        );

        let previewOk = null;
        if (index === 0 && observed.findings.some((finding) => finding.page)) {
          await evaluate(
            `(() => { const button = [...document.querySelectorAll('.prc-finding button')].find((b) => b.textContent.startsWith('Show on page')); button?.click(); return Boolean(button); })()`,
          );
          try {
            previewOk = await waitFor(
              "(() => { const canvas = document.querySelector('.prc-preview-canvas'); return canvas ? canvas.width > 0 && canvas.height > 0 : false; })()",
              20_000,
              `${name} preview`,
            );
          } catch (error) {
            previewOk = false;
            report.failures.push(`${name}: preview did not render (${error.message})`);
          }
        }
        if (shots.length && (index === 0 || shot.width < 700))
          await screenshot(`${name.replace(/\.pdf$/u, '')}-${shot.width}.png`);

        const problems = [];
        if (observed.resultClass !== want.resultClass)
          problems.push(`result ${observed.resultClass} (expected ${want.resultClass})`);
        if (missing.length) problems.push(`missing findings: ${missing.join(', ')}`);
        if (unexpected.length) problems.push(`unexpected findings: ${unexpected.join(', ')}`);
        if (statusMismatches.length)
          problems.push(`check statuses: ${statusMismatches.join('; ')}`);
        if (observed.overflow) problems.push(`horizontal overflow at ${shot.width}px`);
        if (bannedHits.length) problems.push(`forbidden wording: ${bannedHits.join(', ')}`);
        if (foreign.length) problems.push(`requests left the origin: ${foreign.join(', ')}`);
        if (consoleErrors.length) problems.push(`console errors: ${consoleErrors.join(' | ')}`);
        if (!observed.hasCopy || observed.hasDownloads !== 2)
          problems.push('export buttons missing');
        if (!/pdf\.js \d/u.test(observed.toolInfo)) problems.push('tool info missing');
        if (previewOk === false) problems.push('preview failed');

        report.fixtures.push({
          name,
          width: shot.width,
          durationMs: Date.now() - started,
          resultClass: observed.resultClass,
          title: observed.title,
          findings: gotKeys.length,
          requests: requests.length,
          previewOk,
          ok: problems.length === 0,
          problems,
        });
        for (const problem of problems) report.failures.push(`${name} @${shot.width}: ${problem}`);
        console.log(
          `${problems.length === 0 ? 'ok  ' : 'FAIL'} ${name} @${shot.width} → ${observed.resultClass} (${gotKeys.length} findings, ${requests.length} requests, ${Date.now() - started} ms)${problems.length ? `\n      ${problems.join('\n      ')}` : ''}`,
        );
      }
    }
    cdp.socket.close();
  } finally {
    chrome.kill();
    await Promise.race([exited, sleep(5_000)]);
    rmSync(profile, { recursive: true, force: true });
    clearTimeout(watchdog);
  }
  report.finishedAt = new Date().toISOString();
  writeFileSync(path.join(outDir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  if (report.failures.length > 0) {
    console.error(`e2e: ${report.failures.length} failure(s)`);
    for (const failure of report.failures) console.error(`  - ${failure}`);
    process.exit(1);
  }
  console.log(
    `e2e: OK — ${report.fixtures.length} runs, report at ${path.relative(root, path.join(outDir, 'report.json'))}`,
  );
}

main().catch((error) => {
  console.error('e2e: error', error);
  process.exit(1);
});
