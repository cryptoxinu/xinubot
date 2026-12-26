// Makes Word files, decks and PDF files from invented data. The same call gives the same bytes.
import { esc, relations } from './book.ts';
import { type Part, type ZipFaults, writeZip } from './zip.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

export const run = (text: string, properties = ''): string =>
  `<w:r>${properties === '' ? '' : `<w:rPr>${properties}</w:rPr>`}<w:t xml:space="preserve">${esc(text)}</w:t></w:r>`;
export const para = (inner: string, style = ''): string =>
  `<w:p>${style === '' ? '' : `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>`}${inner.startsWith('<') ? inner : run(inner)}</w:p>`;
export const table = (rows: readonly (readonly string[])[]): string =>
  `<w:tbl>${rows.map((r) => `<w:tr>${r.map((c) => `<w:tc>${c.startsWith('<') ? c : para(c)}</w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>`;

/** The styles have the names that every edition of Word gives them, under the ids of the German one. */
const STYLES =
  `<w:styles xmlns:w="${W}"><w:style w:styleId="Titel"><w:name w:val="Title"/></w:style>` +
  '<w:style w:styleId="berschrift1"><w:name w:val="heading 1"/></w:style>' +
  '<w:style w:styleId="berschrift2"><w:name w:val="heading 2"/></w:style></w:styles>';

export function makeWord(
  o: {
    body: string;
    footnotes?: string;
    header?: string;
    comments?: string;
    settings?: string;
    parts?: Part[];
  },
  faults: ZipFaults = {},
): Buffer {
  const root = (tag: string, inner: string): string =>
    `<w:${tag} xmlns:w="${W}" xmlns:r="${R}">${inner}</w:${tag}>`;
  const more: [name: string, type: string, tag: string, inner: string | undefined][] = [
    ['footnotes', 'footnotes', 'footnotes', o.footnotes],
    ['header1', 'header', 'hdr', o.header],
    ['comments', 'comments', 'comments', o.comments],
    ['settings', 'settings', 'settings', o.settings],
  ];
  const there = more.filter(([, , , inner]) => inner !== undefined);
  return writeZip(
    [
      ['_rels/.rels', relations([['r1', 'officeDocument', 'word/document.xml']])],
      ['word/document.xml', root('document', `<w:body>${o.body}</w:body>`)],
      ['word/styles.xml', STYLES],
      [
        'word/_rels/document.xml.rels',
        relations([
          ['s', 'styles', 'styles.xml'],
          ...there.map(([n, type]) => [n, type, `${n}.xml`] as const),
        ]),
      ],
      ...there.map(([name, , tag, inner]): Part => [`word/${name}.xml`, root(tag, inner ?? '')]),
      ...(o.parts ?? []),
    ],
    faults,
  );
}

export interface SlideMade {
  title: string;
  lines?: string[];
  /** `<` for a cell that goes with the one to its left. */
  rows?: string[][];
  notes?: string;
  hidden?: boolean;
}
export function makeDeck(slides: readonly SlideMade[]): Buffer {
  const paragraphs = (lines: readonly string[]): string =>
    lines.map((l) => `<a:p><a:r><a:t>${esc(l)}</a:t></a:r></a:p>`).join('');
  const box = (kind: string, lines: readonly string[]): string =>
    `<p:sp><p:nvSpPr><p:nvPr><p:ph type="${kind}"/></p:nvPr></p:nvSpPr><p:txBody>${paragraphs(lines)}</p:txBody></p:sp>`;
  const grid = (rows: readonly string[][]): string =>
    `<p:graphicFrame><a:graphic><a:graphicData><a:tbl>${rows.map((r) => `<a:tr>${r.map((c) => (c === '<' ? '<a:tc hMerge="1"/>' : `<a:tc><a:txBody>${paragraphs([c])}</a:txBody></a:tc>`)).join('')}</a:tr>`).join('')}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
  const root = (tag: string, inner: string, more = ''): string =>
    `<p:${tag} xmlns:p="${P}" xmlns:a="${A}" xmlns:r="${R}"${more}><p:cSld><p:spTree>${inner}</p:spTree></p:cSld></p:${tag}>`;
  const parts: Part[] = [
    ['_rels/.rels', relations([['r1', 'officeDocument', 'ppt/presentation.xml']])],
    [
      'ppt/presentation.xml',
      `<p:presentation xmlns:p="${P}" xmlns:r="${R}"><p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="s${i + 1}"/>`).join('')}</p:sldIdLst></p:presentation>`,
    ],
    [
      'ppt/_rels/presentation.xml.rels',
      relations(slides.map((_, i) => [`s${i + 1}`, 'slide', `slides/slide${i + 1}.xml`])),
    ],
  ];
  slides.forEach((s, i) => {
    parts.push([
      `ppt/slides/slide${i + 1}.xml`,
      root(
        'sld',
        box('title', [s.title]) + box('body', s.lines ?? []) + (s.rows === undefined ? '' : grid(s.rows)),
        s.hidden === true ? ' show="0"' : '',
      ),
    ]);
    if (s.notes === undefined) return;
    parts.push([
      `ppt/slides/_rels/slide${i + 1}.xml.rels`,
      relations([['n', 'notesSlide', `../notesSlides/notesSlide${i + 1}.xml`]]),
    ]);
    parts.push([
      `ppt/notesSlides/notesSlide${i + 1}.xml`,
      root('notes', box('body', [s.notes]) + box('sldNum', ['7'])),
    ]);
  });
  return writeZip(parts);
}

/** A Japanese font that is only named and not in the file, as office programs write it. Texts are in Shift JIS. */
export const JAPANESE =
  '<< /Type /Font /Subtype /Type0 /BaseFont /Invented-Mincho /Encoding /90ms-RKSJ-H /DescendantFonts [<< /Type /Font /Subtype /CIDFontType0 /BaseFont /Invented-Mincho /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 2 >> /FontDescriptor << /Type /FontDescriptor /FontName /Invented-Mincho /Flags 6 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 800 /Descent -200 /CapHeight 700 /StemV 80 >> >>] >>';

/** One text of a page with its place from the lower left. */
export type Placed = readonly [x: number, y: number, text: string];
/** A PDF with one font, a table of contents if asked, and nothing on a page without texts. */
export function makePdf(
  pages: readonly (readonly Placed[])[],
  o: {
    titles?: readonly (readonly [text: string, page: number])[];
    size?: string;
    locked?: boolean;
    more?: string;
    /** The font, in place of a Latin one. */
    font?: string;
    /** What the first page draws, packed, in place of its texts. */
    packed?: Buffer;
    /** What is drawn over the first page, such as the fields of a form: the inside of each dictionary. */
    over?: readonly string[];
  } = {},
): Buffer {
  const { titles = [], size = '0 0 595 842' } = o;
  const objects: string[] = [];
  const add = (body: string): number => objects.push(body);
  const stream = (text: string, filter = ''): string =>
    `<< /Length ${Buffer.byteLength(text, 'latin1')}${filter} >>\nstream\n${text}\nendstream`;
  const [catalog, tree, font] = [
    add(''),
    add(''),
    add(o.font ?? '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'),
  ];
  const over = (o.over ?? []).map((inside) => add(`<< /Type /Annot ${inside} >>`));
  const list = over.map((n) => `${n} 0 R`).join(' ');
  const sheets = pages.map((texts, i) => {
    const drawn = texts
      .map(([x, y, t]) => `BT /F1 10 Tf ${x} ${y} Td (${t.replaceAll(/[\\()]/g, '\\$&')}) Tj ET`)
      .join('\n');
    const content = add(
      i === 0 && o.packed !== undefined
        ? stream(o.packed.toString('latin1'), ' /Filter /FlateDecode')
        : stream(drawn),
    );
    return add(
      `<< /Type /Page /Parent ${tree} 0 R /MediaBox [${size}] /Contents ${content} 0 R /Resources << /Font << /F1 ${font} 0 R >> >>${i === 0 && list !== '' ? ` /Annots [${list}]` : ''} >>`,
    );
  });
  objects[tree - 1] =
    `<< /Type /Pages /Count ${pages.length} /Kids [${sheets.map((n) => `${n} 0 R`).join(' ')}] >>`;
  let outline = '';
  if (titles.length > 0) {
    const root = add('');
    const first = root + 1;
    titles.forEach(([text, page], i) =>
      add(
        `<< /Title (${text}) /Parent ${root} 0 R /Dest [${sheets[page - 1]} 0 R /Fit]${i > 0 ? ` /Prev ${first + i - 1} 0 R` : ''}${i + 1 < titles.length ? ` /Next ${first + i + 1} 0 R` : ''} >>`,
      ),
    );
    objects[root - 1] =
      `<< /Type /Outlines /First ${first} 0 R /Last ${first + titles.length - 1} 0 R /Count ${titles.length} >>`;
    outline = ` /Outlines ${root} 0 R`;
  }
  objects[catalog - 1] =
    `<< /Type /Catalog /Pages ${tree} 0 R${outline}${list === '' ? '' : ` /AcroForm << /Fields [${list}] >>`}${o.more ?? ''} >>`;
  const lock =
    o.locked === true
      ? ` /Encrypt << /Filter /Standard /V 1 /R 2 /P -4 /O <${'41'.repeat(32)}> /U <${'42'.repeat(32)}> >> /ID [<00> <00>]`
      : '';
  let text = '%PDF-1.7\n';
  const places = objects.map((body, i) => {
    const at = Buffer.byteLength(text, 'latin1');
    text += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const start = Buffer.byteLength(text, 'latin1');
  text += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${places.map((p) => `${String(p).padStart(10, '0')} 00000 n \n`).join('')}`;
  text += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R${lock} >>\nstartxref\n${start}\n%%EOF\n`;
  return Buffer.from(text, 'latin1');
}
