# Changelog

All notable changes to this project are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## Unreleased

- PDF dates such as `D:20261229212000` are no longer reported as payment card numbers.

## 0.1.0 — 2026-09-19

First public version.

- Fourteen checks: file identity, document structure, text layer, hidden text (rendered page plus
  operator list), annotations, metadata, embedded files, bookmarks, layers, form fields,
  JavaScript, earlier versions, search terms and built-in identifier patterns.
- Three result classes and a coverage statement exported as text or JSON
  (`schema/coverage-statement.schema.json`).
- Runs entirely in the browser with pdf.js 6.3.289; the scan runs in a terminable Web Worker.
- Deterministic test corpus of 20 generated PDFs, Node test suite, and a headless-Chrome
  end-to-end script.
