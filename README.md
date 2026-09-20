# DocHush PDF Redaction Checker

A browser-only checker for redacted PDFs. Drop a file and it reports text that is still present under
black boxes, invisible text, hidden data (document information, XMP, bookmarks, attachments, form
field values, JavaScript, hidden layers), earlier versions kept by incremental saves, and any words,
numbers or identifier patterns you ask it to look for. The file is parsed and rendered inside your
browser with [pdf.js](https://github.com/mozilla/pdf.js); nothing is uploaded.

- Hosted page: <https://dochush.com/tools/pdf-redaction-checker/>
- How-to guide: <https://dochush.com/guides/check-redacted-pdf/>
- Licence: Apache-2.0 (test corpus: CC BY 4.0)

## What the result means

Every run ends in exactly one of three result classes, followed by a **coverage statement** that
lists what was checked, what was found and what was not examined.

| Result                                      | Meaning                                                                                                                        |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Risk found                                  | At least one check found content a recipient could recover. Each finding says where it is and how it was detected.             |
| No issue found within this check's coverage | The checks that ran found nothing within their coverage. This says nothing about content the checks cannot see.                |
| Could not verify                            | A check failed, timed out, was cancelled or could not run (for example a missing password), so the result cannot be relied on. |

A clean result is never a statement about the whole file. Findings marked _Needs review_ or
_Information_ do not change the result class; a risk finding always does, and an incomplete check
always turns an otherwise clean result into _Could not verify_.

## What it checks

| Check               | What it can show                                                                                                                                                                                                                                                                          | What it cannot show                                                                                                                                |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| File identity       | Size and SHA-256 of the exact bytes checked.                                                                                                                                                                                                                                              |                                                                                                                                                    |
| Document structure  | PDF version, encryption, linearisation, signature objects, a modified document ID.                                                                                                                                                                                                        | Whether any of these is a problem for your situation.                                                                                              |
| Text layer per page | Whether each page has text, is image-only, or carries an invisible text layer over an image.                                                                                                                                                                                              | The content of image pixels (no OCR).                                                                                                              |
| Hidden text         | Text under a dark cover drawn in the page content, text covered by an annotation, text in rendering mode 3/7, text in a hidden layer, text drawn in a near-background colour, text outside the visible page area. Detection combines the rendered page with the page's drawing operators. | Text hidden in ways that leave no trace in the text layer or operators; covers that are rotated or non-rectangular are checked only approximately. |
| Annotations         | Redaction marks that were never applied, file-attachment annotations, annotation text, hidden annotations, annotations that overlap text.                                                                                                                                                 | Whether an annotation's appearance matches what a specific reader shows.                                                                           |
| Metadata            | Document information fields and the XMP packet.                                                                                                                                                                                                                                           | Metadata held outside the PDF (file system, mail headers).                                                                                         |
| Embedded files      | Presence, name, size and description of attachments.                                                                                                                                                                                                                                      | Their contents; attachments are not opened.                                                                                                        |
| Bookmarks           | Outline titles.                                                                                                                                                                                                                                                                           |                                                                                                                                                    |
| Layers              | Optional content groups that are hidden by default; text found inside them is reported as hidden text.                                                                                                                                                                                    | Graphics inside hidden layers.                                                                                                                     |
| Form fields         | Field values and default values; presence of XFA data.                                                                                                                                                                                                                                    | XFA packets are not parsed.                                                                                                                        |
| JavaScript          | Document-level and page-level script actions and the open action.                                                                                                                                                                                                                         | What the script would do.                                                                                                                          |
| Earlier versions    | Text in earlier revisions kept by incremental saves, found by truncating the file at previous end-of-file markers and reading each prefix as a document.                                                                                                                                  | Unreferenced objects, object streams and cross-reference streams are not audited exhaustively.                                                     |
| Search              | Your terms in page text (visible and hidden), earlier versions, metadata, annotations, form values, bookmarks, attachment names and scripts, plus literal bytes of the term anywhere in the file (Latin-1 and UTF-16BE). Numbers match regardless of grouping.                            | Terms inside compressed streams that no parsed object references.                                                                                  |
| Patterns            | Email addresses, phone numbers, US Social Security numbers, payment card numbers (Luhn) and IBANs (checksum). Every match is labelled _pattern match, unverified_.                                                                                                                        | Anything a pattern does not describe; matches are heuristic.                                                                                       |

### What it cannot prove

- Pixels of scanned pages and images are not read (no OCR); a scan with a black box painted on it
  is reported as an image-only page, not as clean.
- One parser (pdf.js) is used; another reader may extract text differently.
- Leakage through the positions of remaining glyphs (Bland, Iyer and Levchenko, 2022) and inference
  from surrounding context are not detected.
- Contents of embedded files are not searched.
- Earlier versions are found by truncation only; unreferenced objects are not exhaustively audited.
- Pattern matches are heuristic and unverified.

These limits are printed in every coverage statement.

## Privacy

- The file is read with the File API and processed by pdf.js in a Web Worker inside the page. No
  request carries file data; there is no upload endpoint.
- After the page has loaded, the only requests are for the app's own static files on the same
  origin: the pdf.js worker, the scan worker, and standard fonts, CMaps and image decoders that
  pdf.js fetches on demand for some files.
- No analytics, cookies, local storage or service worker. Nothing about the file, the search terms
  or the result is stored or sent.
- The standalone page ships a Content-Security-Policy that permits scripts and workers from its own
  origin only. The deployed copy on dochush.com receives an equivalent policy through HTTP headers.
- To verify: open the browser's developer tools, watch the Network panel while checking a file, and
  confirm that no request leaves the origin. `scripts/e2e-cdp.mjs` asserts the same in CI.

## Verify a deployed copy against this repository

Every build writes `dist/MANIFEST.json` with the package version, the git commit, the pdf.js
version and the SHA-256 of every file. The copy on dochush.com publishes the same data as
`/tools/checker/VERSION.json`. To compare:

```sh
git clone https://github.com/dochush/pdf-redaction-checker.git
cd pdf-redaction-checker
git checkout <commit from VERSION.json>
pnpm install --frozen-lockfile
CHECKER_BASE=/tools/checker/ pnpm build
sha256sum dist/app.js   # compare with VERSION.json → sha256["app.js"]
```

The build is deterministic for a given commit and toolchain (Node and pnpm versions are pinned in
`.node-version` and `package.json`). A different platform or toolchain can change the bytes; if the
hashes differ, compare the unminified behaviour or rebuild with the pinned versions before drawing
conclusions.

## Run it locally

Requirements: Node 24 (see `.node-version`) and pnpm 10 (`corepack enable` picks the pinned version).

```sh
pnpm install
pnpm dev            # http://127.0.0.1:5173/
pnpm build          # production bundle in dist/, verified by scripts/verify-dist.mjs
pnpm preview        # serve dist/ at http://127.0.0.1:4173/
pnpm check          # type-check, lint, formatting
pnpm test           # unit tests and the fixture corpus (Node, @napi-rs/canvas)
pnpm e2e            # headless Chrome against the preview server
pnpm fixtures:check # the committed test PDFs match the generator
```

`CHECKER_BASE` sets the public path of the bundle (`/` by default, `/tools/checker/` on
dochush.com, `/pdf-redaction-checker/` on GitHub Pages).

## Embedding

The bundle mounts into `#checker-app` (or `#app`) and reads `data-version` and `data-commit` from
that element when present; otherwise it uses the values baked in at build time. It needs
`app.css`, `app.js` and the `chunks/` and `pdfjs/` directories served from the same base. All class
names are prefixed `prc-` and the font is inherited from the host page.

## Coverage statement format

The JSON export follows `schema/coverage-statement.schema.json` (JSON Schema 2020-12, no additional
properties). The plain-text export contains the same information. Both are produced from the same
object in the browser; nothing is computed server-side.

## Test corpus

`fixtures/` holds small generated PDFs, one per failure mode, with fictional data. See
[fixtures/README.md](fixtures/README.md) for the list, how they are built and their CC BY 4.0
licence. `tests/fixtures.test.ts` analyses each one and compares the result with
`fixtures/expected.json`; `scripts/e2e-cdp.mjs` repeats the comparison in a real browser.

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md) for the development workflow and the wording rules every
message in the checker must follow, and [SECURITY.md](SECURITY.md) for how to report a problem
privately.

## Licence

Apache License 2.0; see [LICENSE](LICENSE) and [NOTICE](NOTICE). Bundled third-party components are
listed in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md). The test corpus is CC BY 4.0.
