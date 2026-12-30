#!/usr/bin/env node
// Deterministic, dependency-free PDF fixtures for the redaction checker.
//
// Every file is written by hand (PDF 1.7, uncompressed streams, base-14 Helvetica, fixed /ID,
// no dates) so the bytes are reproducible: `node fixtures/build.mjs --check` rebuilds them in
// memory and fails if the committed files differ. All names, numbers and addresses are fictional.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const outDir = fileURLToPath(new URL('./', import.meta.url));
const checkOnly = process.argv.includes('--check');

// ---------------------------------------------------------------------------------------------
// Minimal PDF writer
// ---------------------------------------------------------------------------------------------

const latin1 = (text) => Buffer.from(text, 'latin1');
const escapeString = (text) => text.replace(/[\\()]/gu, (ch) => `\\${ch}`).replace(/\r/gu, '\\r');
const pdfString = (text) => `(${escapeString(text)})`;
const hex = (buffer) => `<${Buffer.from(buffer).toString('hex')}>`;

class Writer {
  constructor(version = '1.7') {
    this.header = latin1(`%PDF-${version}\n%âãÏÓ\n`);
    this.objects = [];
  }

  reserve() {
    this.objects.push(null);
    return this.objects.length;
  }

  set(num, body) {
    this.objects[num - 1] = Buffer.isBuffer(body) ? body : latin1(body);
  }

  add(body) {
    const num = this.reserve();
    this.set(num, body);
    return num;
  }

  serialize({ root, info, ids, encrypt }) {
    const parts = [this.header];
    const offsets = [];
    let position = this.header.length;
    this.objects.forEach((body, index) => {
      if (!body) throw new Error(`object ${index + 1} was reserved but never set`);
      const chunk = Buffer.concat([latin1(`${index + 1} 0 obj\n`), body, latin1('\nendobj\n')]);
      offsets.push(position);
      position += chunk.length;
      parts.push(chunk);
    });
    const xrefOffset = position;
    const size = this.objects.length + 1;
    let xref = `xref\n0 ${size}\n0000000000 65535 f \n`;
    for (const offset of offsets) xref += `${String(offset).padStart(10, '0')} 00000 n \n`;
    const trailer =
      `trailer\n<< /Size ${size} /Root ${root} 0 R` +
      (info ? ` /Info ${info} 0 R` : '') +
      (encrypt ? ` /Encrypt ${encrypt} 0 R` : '') +
      ` /ID [${hex(ids[0])} ${hex(ids[1])}] >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
    parts.push(latin1(xref), latin1(trailer));
    return { bytes: Buffer.concat(parts), xrefOffset, size };
  }
}

// Appends an incremental update section that replaces existing objects in place.
function appendIncrementalUpdate(previous, { updates, root, info, ids, prevXref, size }) {
  const parts = [previous];
  let position = previous.length;
  const entries = [];
  for (const { num, body } of updates) {
    const chunk = Buffer.concat([latin1(`${num} 0 obj\n`), latin1(body), latin1('\nendobj\n')]);
    entries.push({ num, offset: position });
    position += chunk.length;
    parts.push(chunk);
  }
  const xrefOffset = position;
  let xref = 'xref\n0 1\n0000000000 65535 f \n';
  for (const { num, offset } of entries)
    xref += `${num} 1\n${String(offset).padStart(10, '0')} 00000 n \n`;
  const trailer =
    `trailer\n<< /Size ${size} /Root ${root} 0 R` +
    (info ? ` /Info ${info} 0 R` : '') +
    ` /Prev ${prevXref} /ID [${hex(ids[0])} ${hex(ids[1])}] >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  parts.push(latin1(xref), latin1(trailer));
  return Buffer.concat(parts);
}

const streamObject = (dictionary, data) => {
  const bytes = Buffer.isBuffer(data) ? data : latin1(data);
  return Buffer.concat([
    latin1(`<< ${dictionary} /Length ${bytes.length} >>\nstream\n`),
    bytes,
    latin1('\nendstream'),
  ]);
};

// A freshly written file carries the same value twice; only an updated file gets a new second ID.
const idPair = (label, { updated = false } = {}) => {
  const digest = createHash('sha256').update(`pdf-redaction-checker-fixture:${label}`).digest();
  return [digest.subarray(0, 16), updated ? digest.subarray(16, 32) : digest.subarray(0, 16)];
};

// Text helpers ----------------------------------------------------------------------------------

function textBlock(
  lines,
  { x = 72, y = 720, size = 12, leading = 16, font = 'F1', before = '' } = {},
) {
  const ops = lines.map((line, index) => `${index === 0 ? '' : 'T* '}${pdfString(line)} Tj`);
  return `BT ${before}/${font} ${size} Tf ${leading} TL ${x} ${y} Td ${ops.join(' ')} ET`;
}

const CLEAN_LINES = [
  'Fictional services agreement between Northwind Traders and Contoso Ltd.',
  'This document contains only invented information for testing redaction tools.',
  'Clause 8 limits liability to the fees paid in the preceding twelve months.',
];

// Standard document skeleton: font, one or more pages, catalog. Returns object numbers.
function skeleton(
  writer,
  { pageCount = 1, mediaBox = '[0 0 612 792]', extraPage = '', extraCatalog = '' } = {},
) {
  const font = writer.add(
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  );
  const pages = writer.reserve();
  const pageNums = [];
  const contentNums = [];
  for (let index = 0; index < pageCount; index += 1) {
    pageNums.push(writer.reserve());
    contentNums.push(writer.reserve());
  }
  const catalog = writer.reserve();
  return {
    font,
    pages,
    pageNums,
    contentNums,
    catalog,
    finish({
      contents,
      resources = [],
      annots = [],
      catalogExtras = extraCatalog,
      pageExtras = extraPage,
    }) {
      pageNums.forEach((pageNum, index) => {
        const resourceEntries = [`/Font << /F1 ${font} 0 R >>`, ...(resources[index] ?? [])];
        const annotEntry = annots[index]?.length
          ? ` /Annots [${annots[index].map((n) => `${n} 0 R`).join(' ')}]`
          : '';
        const extras = Array.isArray(pageExtras) ? (pageExtras[index] ?? '') : pageExtras;
        writer.set(
          pageNum,
          `<< /Type /Page /Parent ${pages} 0 R /MediaBox ${mediaBox}${extras} /Resources << ${resourceEntries.join(' ')} >> /Contents ${contentNums[index]} 0 R${annotEntry} >>`,
        );
        writer.set(contentNums[index], streamObject('', contents[index]));
      });
      writer.set(
        pages,
        `<< /Type /Pages /Kids [${pageNums.map((n) => `${n} 0 R`).join(' ')}] /Count ${pageCount} >>`,
      );
      writer.set(catalog, `<< /Type /Catalog /Pages ${pages} 0 R${catalogExtras} >>`);
      return catalog;
    },
  };
}

// 8x8 grey raster drawn across the whole page; stands in for a scanned page.
function greyImage(writer, value = 0xcc) {
  return writer.add(
    streamObject(
      '/Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceGray /BitsPerComponent 8',
      Buffer.alloc(64, value),
    ),
  );
}
const drawFullPageImage = 'q 468 0 0 648 72 72 cm /Im1 Do Q';

// ---------------------------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------------------------

const fixtures = new Map();
const define = (name, build) => fixtures.set(name, build);

define('clean-text.pdf', () => {
  const w = new Writer();
  const s = skeleton(w);
  const root = s.finish({
    contents: [
      textBlock(CLEAN_LINES) + ' ' + textBlock(['Signed on behalf of both parties.'], { y: 640 }),
    ],
  });
  return w.serialize({ root, ids: idPair('clean-text') }).bytes;
});

define('cover-rect-content.pdf', () => {
  const w = new Writer();
  const s = skeleton(w);
  const content =
    textBlock(CLEAN_LINES) +
    ' ' +
    textBlock(['Contact: Jane Roe, account 4471-0092-7731'], { y: 695 }) +
    // A black rectangle drawn after the text: the classic cover-up.
    ' q 0 g 66 690 300 18 re f Q';
  const root = s.finish({ contents: [content] });
  return w.serialize({ root, ids: idPair('cover-rect-content') }).bytes;
});

function squareAnnotFixture(label, { withAppearance }) {
  return () => {
    const w = new Writer();
    const s = skeleton(w);
    const appearance = withAppearance
      ? w.add(
          streamObject('/Type /XObject /Subtype /Form /BBox [0 0 300 18]', '0 g 0 0 300 18 re f'),
        )
      : null;
    const annot = w.add(
      `<< /Type /Annot /Subtype /Square /Rect [66 690 366 708] /IC [0 0 0] /C [0 0 0] /F 4 /P ${s.pageNums[0]} 0 R` +
        (appearance ? ` /AP << /N ${appearance} 0 R >>` : '') +
        ' >>',
    );
    const content =
      textBlock(CLEAN_LINES) +
      ' ' +
      textBlock(['Contact: Jane Roe, account 4471-0092-7731'], { y: 695 });
    const root = s.finish({ contents: [content], annots: [[annot]] });
    return w.serialize({ root, ids: idPair(label) }).bytes;
  };
}
define(
  'cover-square-annot.pdf',
  squareAnnotFixture('cover-square-annot', { withAppearance: true }),
);
define(
  'cover-square-annot-noap.pdf',
  squareAnnotFixture('cover-square-annot-noap', { withAppearance: false }),
);

define('unapplied-redact-annot.pdf', () => {
  const w = new Writer();
  const s = skeleton(w);
  const annot = w.add(
    `<< /Type /Annot /Subtype /Redact /Rect [66 690 366 708] /QuadPoints [66 708 366 708 66 690 366 690] /IC [0 0 0] /OverlayText (REDACTED) /F 4 /P ${s.pageNums[0]} 0 R >>`,
  );
  const content =
    textBlock(CLEAN_LINES) +
    ' ' +
    textBlock(['Contact: Jane Roe, account 4471-0092-7731'], { y: 695 });
  const root = s.finish({ contents: [content], annots: [[annot]] });
  return w.serialize({ root, ids: idPair('unapplied-redact-annot') }).bytes;
});

define('white-text.pdf', () => {
  const w = new Writer();
  const s = skeleton(w);
  const content =
    textBlock(CLEAN_LINES) +
    ' q 1 g ' +
    textBlock(['Hidden note: Jane Roe owes 4,200 dollars'], { y: 640 }) +
    ' Q';
  const root = s.finish({ contents: [content] });
  return w.serialize({ root, ids: idPair('white-text') }).bytes;
});

define('render-mode-3.pdf', () => {
  const w = new Writer();
  const s = skeleton(w);
  const image = greyImage(w);
  // An OCR-style layer: invisible text (rendering mode 3) on top of a page image.
  const content =
    drawFullPageImage +
    ' ' +
    textBlock(['Scanned letter regarding Jane Roe', 'Reference 123-45-6789'], {
      before: '3 Tr ',
      y: 700,
    });
  const root = s.finish({ contents: [content], resources: [[`/XObject << /Im1 ${image} 0 R >>`]] });
  return w.serialize({ root, ids: idPair('render-mode-3') }).bytes;
});

define('offpage-text.pdf', () => {
  const w = new Writer();
  const s = skeleton(w, { mediaBox: '[0 0 700 792]', extraPage: ' /CropBox [0 0 612 792]' });
  // Text placed inside the MediaBox but outside the CropBox is never displayed.
  const content =
    textBlock(CLEAN_LINES) + ' ' + textBlock(['Jane Roe'], { x: 630, y: 700, size: 10 });
  const root = s.finish({ contents: [content] });
  return w.serialize({ root, ids: idPair('offpage-text') }).bytes;
});

define('metadata-leak.pdf', () => {
  const w = new Writer();
  const s = skeleton(w);
  const xmp = `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:pdf="http://ns.adobe.com/pdf/1.3/">
   <dc:title><rdf:Alt><rdf:li xml:lang="x-default">Draft settlement - Jane Roe</rdf:li></rdf:Alt></dc:title>
   <dc:creator><rdf:Seq><rdf:li>Jane Roe</rdf:li></rdf:Seq></dc:creator>
   <pdf:Keywords>Jane Roe, settlement, confidential</pdf:Keywords>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;
  const metadata = w.add(streamObject('/Type /Metadata /Subtype /XML', Buffer.from(xmp, 'utf8')));
  const info = w.add(
    '<< /Title (Draft settlement - Jane Roe) /Author (Jane Roe) /Subject (Settlement of claim 2026-0042) /Keywords (Jane Roe, settlement, confidential) /Creator (Fictional Word Processor) /Producer (Fixture writer) >>',
  );
  const root = s.finish({
    contents: [
      textBlock(CLEAN_LINES) +
        ' ' +
        textBlock(['The parties agree to the terms above.'], { y: 640 }),
    ],
    catalogExtras: ` /Metadata ${metadata} 0 R`,
  });
  return w.serialize({ root, info, ids: idPair('metadata-leak') }).bytes;
});

define('metadata-dates.pdf', () => {
  const w = new Writer();
  const s = skeleton(w);
  // The digits of this date pass the Luhn check.
  const info = w.add(
    "<< /CreationDate (D:20261229212000Z00'00') /ModDate (D:20261229212000+01'00') /SourceModified (D:20261229212000) >>",
  );
  const root = s.finish({ contents: [textBlock(CLEAN_LINES)] });
  return w.serialize({ root, info, ids: idPair('metadata-dates') }).bytes;
});

define('attachment.pdf', () => {
  const w = new Writer();
  const s = skeleton(w);
  const embedded = w.add(
    streamObject(
      '/Type /EmbeddedFile /Subtype /text#2Fplain',
      'Internal notes: Jane Roe disputes the invoice total.\n',
    ),
  );
  const filespec = w.add(
    `<< /Type /Filespec /F (notes.txt) /UF (notes.txt) /Desc (Internal notes) /EF << /F ${embedded} 0 R >> >>`,
  );
  const root = s.finish({
    contents: [textBlock(CLEAN_LINES)],
    catalogExtras: ` /Names << /EmbeddedFiles << /Names [(notes.txt) ${filespec} 0 R] >> >>`,
  });
  return w.serialize({ root, ids: idPair('attachment') }).bytes;
});

define('bookmarks.pdf', () => {
  const w = new Writer();
  const s = skeleton(w);
  const outlines = w.reserve();
  const item = w.add(
    `<< /Title (Section 2: Jane Roe statement) /Parent ${outlines} 0 R /Dest [${s.pageNums[0]} 0 R /XYZ 0 792 0] >>`,
  );
  w.set(outlines, `<< /Type /Outlines /First ${item} 0 R /Last ${item} 0 R /Count 1 >>`);
  const root = s.finish({
    contents: [textBlock(CLEAN_LINES)],
    catalogExtras: ` /Outlines ${outlines} 0 R /PageMode /UseOutlines`,
  });
  return w.serialize({ root, ids: idPair('bookmarks') }).bytes;
});

define('hidden-layer.pdf', () => {
  const w = new Writer();
  const s = skeleton(w);
  const group = w.add('<< /Type /OCG /Name (Hidden notes) >>');
  const content =
    textBlock(CLEAN_LINES) +
    ' /OC /oc1 BDC ' +
    textBlock(['Reviewer note: Jane Roe asked for 4,200 dollars'], { y: 640 }) +
    ' EMC';
  const root = s.finish({
    contents: [content],
    resources: [[`/Properties << /oc1 ${group} 0 R >>`]],
    catalogExtras: ` /OCProperties << /OCGs [${group} 0 R] /D << /OFF [${group} 0 R] /Order [${group} 0 R] >> >>`,
  });
  return w.serialize({ root, ids: idPair('hidden-layer') }).bytes;
});

define('form-field.pdf', () => {
  const w = new Writer();
  const s = skeleton(w);
  const appearance = w.add(
    streamObject(
      `/Type /XObject /Subtype /Form /BBox [0 0 228 20] /Resources << /Font << /Helv ${s.font} 0 R >> >>`,
      '/Tx BMC q BT /Helv 12 Tf 0 g 2 5 Td (Jane Roe) Tj ET Q EMC',
    ),
  );
  const widget = w.add(
    `<< /Type /Annot /Subtype /Widget /FT /Tx /T (client_name) /V (Jane Roe) /Rect [72 600 300 620] /F 4 /P ${s.pageNums[0]} 0 R /DA (/Helv 12 Tf 0 g) /AP << /N ${appearance} 0 R >> >>`,
  );
  const root = s.finish({
    contents: [textBlock(CLEAN_LINES) + ' ' + textBlock(['Client name:'], { y: 630 })],
    annots: [[widget]],
    catalogExtras: ` /AcroForm << /Fields [${widget} 0 R] /DA (/Helv 0 Tf 0 g) /DR << /Font << /Helv ${s.font} 0 R >> >> >>`,
  });
  return w.serialize({ root, ids: idPair('form-field') }).bytes;
});

define('javascript.pdf', () => {
  const w = new Writer();
  const s = skeleton(w);
  const root = s.finish({
    contents: [textBlock(CLEAN_LINES)],
    catalogExtras:
      ' /OpenAction << /S /JavaScript /JS (app.alert\\("Prepared for Jane Roe"\\);) >>',
  });
  return w.serialize({ root, ids: idPair('javascript') }).bytes;
});

define('incremental-update.pdf', () => {
  const w = new Writer();
  const s = skeleton(w);
  const ids = idPair('incremental-update');
  const root = s.finish({
    contents: [
      textBlock(CLEAN_LINES) +
        ' ' +
        textBlock(['Claimant: Jane Roe, account 4471-0092-7731'], { y: 695 }),
    ],
  });
  const first = w.serialize({ root, ids });
  // Version 2 replaces the page content without the claimant line, but the first version is
  // still in the file and reachable through /Prev.
  const replacement = streamObject(
    '',
    textBlock(CLEAN_LINES) + ' ' + textBlock(['Claimant: [removed]'], { y: 695 }),
  ).toString('latin1');
  return appendIncrementalUpdate(first.bytes, {
    updates: [{ num: s.contentNums[0], body: replacement }],
    root,
    ids: idPair('incremental-update', { updated: true }),
    prevXref: first.xrefOffset,
    size: first.size,
  });
});

define('pattern-pii.pdf', () => {
  const w = new Writer();
  const s = skeleton(w);
  const content = textBlock(
    [
      'Fictional contact sheet used to test pattern detection.',
      'Email: jane.roe@example.com',
      'Phone: +1 (555) 010-4477',
      'Social security number: 123-45-6789',
      'Card: 4111 1111 1111 1111',
      'IBAN: GB82 WEST 1234 5698 7654 32',
    ],
    { leading: 18 },
  );
  const root = s.finish({ contents: [content] });
  return w.serialize({ root, ids: idPair('pattern-pii') }).bytes;
});

define('image-only-redacted.pdf', () => {
  const w = new Writer();
  const s = skeleton(w);
  const image = greyImage(w);
  const content = drawFullPageImage + ' q 0 g 100 600 300 20 re f Q';
  const root = s.finish({ contents: [content], resources: [[`/XObject << /Im1 ${image} 0 R >>`]] });
  return w.serialize({ root, ids: idPair('image-only-redacted') }).bytes;
});

define('many-pages.pdf', () => {
  const w = new Writer();
  const count = 60;
  const s = skeleton(w, { pageCount: count });
  const contents = [];
  for (let page = 1; page <= count; page += 1) {
    contents.push(textBlock([`Page ${page} of ${count}`, ...CLEAN_LINES]));
  }
  const root = s.finish({ contents });
  return w.serialize({ root, ids: idPair('many-pages') }).bytes;
});

// Standard security handler, revision 2 (40-bit RC4). The default variant has an empty user
// password (opens without prompting); the other needs a user password.
const encryptedFixture =
  (label, { userPassword = '' } = {}) =>
  () => {
    const PAD = Buffer.from(
      '28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a',
      'hex',
    );
    const md5 = (...buffers) => createHash('md5').update(Buffer.concat(buffers)).digest();
    const rc4 = (key, data) => {
      const s = new Uint8Array(256);
      for (let i = 0; i < 256; i += 1) s[i] = i;
      for (let i = 0, j = 0; i < 256; i += 1) {
        j = (j + s[i] + key[i % key.length]) & 0xff;
        [s[i], s[j]] = [s[j], s[i]];
      }
      const out = Buffer.alloc(data.length);
      for (let k = 0, i = 0, j = 0; k < data.length; k += 1) {
        i = (i + 1) & 0xff;
        j = (j + s[i]) & 0xff;
        [s[i], s[j]] = [s[j], s[i]];
        out[k] = data[k] ^ s[(s[i] + s[j]) & 0xff];
      }
      return out;
    };
    const padPassword = (password) => Buffer.concat([latin1(password), PAD]).subarray(0, 32);
    const ids = idPair(label);
    const permissions = -1;
    const ownerKey = md5(padPassword('owner-secret')).subarray(0, 5);
    const ownerValue = rc4(ownerKey, padPassword(userPassword)); // Algorithm 3.3
    const permissionBytes = Buffer.alloc(4);
    permissionBytes.writeInt32LE(permissions);
    const fileKey = md5(padPassword(userPassword), ownerValue, permissionBytes, ids[0]).subarray(
      0,
      5,
    ); // 3.2
    const userValue = rc4(fileKey, PAD); // Algorithm 3.4
    const objectKey = (num) =>
      md5(fileKey, Buffer.from([num & 0xff, (num >> 8) & 0xff, (num >> 16) & 0xff, 0, 0])).subarray(
        0,
        10,
      );
    const encryptString = (num, text) => hex(rc4(objectKey(num), latin1(text)));

    const w = new Writer();
    const s = skeleton(w);
    const infoNum = w.reserve();
    const encryptNum = w.add(
      `<< /Filter /Standard /V 1 /R 2 /Length 40 /P ${permissions} /O ${hex(ownerValue)} /U ${hex(userValue)} >>`,
    );
    w.set(
      infoNum,
      `<< /Title ${encryptString(infoNum, 'Encrypted fixture')} /Producer ${encryptString(infoNum, 'Fixture writer')} >>`,
    );
    const contentNum = s.contentNums[0];
    const plainContent =
      textBlock(CLEAN_LINES) + ' ' + textBlock(['Encrypted but readable text.'], { y: 640 });
    const encryptedContent = rc4(objectKey(contentNum), latin1(plainContent));
    // finish() writes the plain stream; overwrite it with the encrypted bytes afterwards.
    const root = s.finish({ contents: [plainContent] });
    w.set(contentNum, streamObject('', encryptedContent));
    return w.serialize({ root, info: infoNum, ids, encrypt: encryptNum }).bytes;
  };
define('encrypted-rc4.pdf', encryptedFixture('encrypted-rc4'));
// User password "roe-2026" (fictional); exercises the password prompt and the give-up path.
define(
  'encrypted-user-password.pdf',
  encryptedFixture('encrypted-user-password', { userPassword: 'roe-2026' }),
);

// ---------------------------------------------------------------------------------------------
// Build / check
// ---------------------------------------------------------------------------------------------

mkdirSync(outDir, { recursive: true });
let changed = 0;
const manifest = {};
for (const [name, build] of fixtures) {
  const bytes = build();
  manifest[name] = {
    bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
  const target = path.join(outDir, name);
  const current = existsSync(target) ? readFileSync(target) : null;
  if (current && current.equals(bytes)) continue;
  changed += 1;
  if (checkOnly) console.error(`fixture differs from committed file: ${name}`);
  else writeFileSync(target, bytes);
}
const manifestPath = path.join(outDir, 'manifest.json');
const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
if (!existsSync(manifestPath) || readFileSync(manifestPath, 'utf8') !== manifestText) {
  changed += 1;
  if (checkOnly) console.error('fixture manifest differs from committed file');
  else writeFileSync(manifestPath, manifestText);
}
if (checkOnly) {
  if (changed) process.exit(1);
  console.log(`fixtures up to date: ${fixtures.size} files`);
} else {
  console.log(`fixtures written: ${fixtures.size} files (${changed} changed)`);
}
