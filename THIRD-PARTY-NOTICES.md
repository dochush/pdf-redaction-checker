# Third-party notices

The production bundle contains the following third-party components. Licence texts are shipped
alongside the files they cover; paths below are relative to `dist/` (and to the `pdfjs-dist`
package they are copied from).

## pdf.js

- Source: <https://github.com/mozilla/pdf.js>, npm package `pdfjs-dist` 6.3.289
- Files: `app.js` (display layer, bundled), `chunks/pdf.worker-*.js`
- Licence: Apache License 2.0 (`node_modules/pdfjs-dist/LICENSE`)

## Standard fonts (from pdf.js `standard_fonts/`)

- Files: `pdfjs/standard_fonts/*.pfb`, `pdfjs/standard_fonts/*.ttf`
- Foxit fonts: see `pdfjs/standard_fonts/LICENSE_FOXIT` (copyright 2014 PDFium Authors,
  redistribution permitted under the conditions stated in that file).
- Liberation fonts: see `pdfjs/standard_fonts/LICENSE_LIBERATION` (Liberation Font Software licence
  agreement as distributed by pdf.js).

## CMaps (from pdf.js `cmaps/`)

- Files: `pdfjs/cmaps/*.bcmap`
- Binary CMaps derived from the Adobe CMap resources, distributed with pdf.js under
  `node_modules/pdfjs-dist/LICENSE`.

## Image decoders, JavaScript fallbacks (from pdf.js `wasm/`)

WebAssembly is disabled in this app; the JavaScript fallback decoders ship instead.

- `pdfjs/wasm/jbig2_nowasm_fallback.js`: JBIG2 decoder. Licences: `pdfjs/wasm/LICENSE_JBIG2`
  (copyright 2014 The PDFium Authors) and `pdfjs/wasm/LICENSE_PDFJS_JBIG2` (Mozilla Foundation,
  Apache License 2.0).
- `pdfjs/wasm/openjpeg_nowasm_fallback.js`: JPEG 2000 decoder. Licences:
  `pdfjs/wasm/LICENSE_OPENJPEG` (OpenJPEG, 2-clause BSD as stated in the file) and
  `pdfjs/wasm/LICENSE_PDFJS_OPENJPEG` (Mozilla Foundation).

## Development dependencies

Vite, TypeScript, Vitest, ESLint, Prettier, Ajv and @napi-rs/canvas are used to build and test the
project and are not part of the shipped bundle. Their licences are in `node_modules/` after
`pnpm install`.
