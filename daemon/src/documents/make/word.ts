import { wrong } from '../limits.ts';
import { escaped, writeZip } from '../patch/zip.ts';
import { XML, inTag, relsOf, typesOf } from './book.ts';
import { checkLetters, isFromRight, waysOf } from './letters.ts';
import { type Block, type Piece, blocksOf, textOf } from './markdown.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
/** A4 with edges of 2.5 cm, in twentieths of a point. */
const PAGE = { width: 11_906, height: 16_838, edge: 1_418 };
const INSIDE = PAGE.width - 2 * PAGE.edge;
const [INK, ACCENT, SOFT, LINE] = ['1F2933', '243B53', '52606D', 'BCCCDC'];
/** Above so many signs a text is likely to go over a page, and then the pages have numbers. */
const LONG = 3_000;

const runs = (pieces: readonly Piece[], isRight = isFromRight(textOf(pieces))): string =>
  pieces
    .flatMap((p) => waysOf(p.text, isRight).map((way) => ({ ...p, ...way })))
    .map((p) => {
      const looks = `${p.code === true ? '<w:rStyle w:val="CodeText"/>' : ''}${p.bold === true ? '<w:b/><w:bCs/>' : ''}${p.italic === true ? '<w:i/><w:iCs/>' : ''}${p.isRight ? '<w:rtl/>' : ''}`;
      const text = p.text
        .split('\n')
        .map((t) => `<w:t xml:space="preserve">${escaped(t)}</w:t>`)
        .join('<w:br/>');
      return `<w:r>${looks === '' ? '' : `<w:rPr>${looks}</w:rPr>`}${text}</w:r>`;
    })
    .join('');
const para = (style: string, inner: string, more = ''): string =>
  `<w:p><w:pPr>${style === '' ? '' : `<w:pStyle w:val="${style}"/>`}${more}</w:pPr>${inner}</w:p>`;

/** A paragraph of a text, which runs from right to left where its first letter does. */
const said = (style: string, pieces: readonly Piece[], more = ''): string => {
  if (!isFromRight(textOf(pieces))) return para(style, runs(pieces), more);
  // The schema has it before the room around the paragraph and its side.
  const at = more.search(/<w:(?:spacing|ind|contextualSpacing|jc)\b/);
  const [first, rest] = at < 0 ? [more, ''] : [more.slice(0, at), more.slice(at)];
  // Such a paragraph turns its side round: the side it begins on is the right one, where figures stand too.
  return para(style, runs(pieces), `${first}<w:bidi/>${rest.replace('<w:jc w:val="right"/>', '')}`);
};

/** Named in the style of every paragraph too, since simple readers pass over the defaults of a document. */
const FONT = '<w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="Arial" w:cs="Arial"/>';

function styles(): string {
  const font = (size: number, color: string, more = ''): string =>
    `<w:rPr>${more}<w:color w:val="${color}"/><w:sz w:val="${size * 2}"/><w:szCs w:val="${size * 2}"/></w:rPr>`;
  const style = (
    id: string,
    name: string,
    p: string,
    r: string,
    more = '<w:basedOn w:val="Normal"/>',
  ): string =>
    `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/>${more}<w:qFormat/>${p === '' ? '' : `<w:pPr>${p}</w:pPr>`}${r}</w:style>`;
  const next = '<w:basedOn w:val="Normal"/><w:next w:val="Normal"/>';
  const heading = (n: number, size: number, before: number, after: number): string =>
    style(
      `Heading${n}`,
      `heading ${n}`,
      `<w:keepNext/><w:keepLines/><w:spacing w:before="${before}" w:after="${after}" w:line="240" w:lineRule="auto"/><w:outlineLvl w:val="${n - 1}"/>`,
      font(size, ACCENT, '<w:b/><w:bCs/>'),
      next,
    );
  const line = (side: string): string => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="${LINE}"/>`;
  return `${XML}<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr>${FONT}<w:color w:val="${INK}"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="140" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/><w:rPr>${FONT}</w:rPr></w:style><w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/><w:uiPriority w:val="1"/><w:semiHidden/></w:style><w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:uiPriority w:val="99"/><w:semiHidden/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>${style('Title', 'Title', '<w:keepNext/><w:spacing w:before="0" w:after="240" w:line="240" w:lineRule="auto"/>', font(24, ACCENT, '<w:b/><w:bCs/>'), next)}${heading(1, 17, 360, 120)}${heading(2, 14, 280, 80)}${heading(3, 12, 220, 60)}${heading(4, 11, 180, 40)}${style('ListParagraph', 'List Paragraph', '<w:spacing w:after="60"/><w:contextualSpacing/>', '')}${style('Quote', 'Quote', `<w:pBdr><w:left w:val="single" w:sz="18" w:space="10" w:color="${LINE}"/></w:pBdr><w:ind w:left="284"/>`, font(11, SOFT, '<w:i/><w:iCs/>'))}${style('Code', 'Code', '<w:keepLines/><w:pBdr/><w:shd w:val="clear" w:color="auto" w:fill="F0F4F8"/><w:spacing w:after="0" w:line="252" w:lineRule="auto"/>'.replace('<w:pBdr/>', ''), '<w:rPr><w:rFonts w:ascii="Menlo" w:hAnsi="Menlo" w:cs="Menlo"/><w:sz w:val="18"/></w:rPr>')}${style('TableText', 'Table Text', '<w:spacing w:before="50" w:after="50" w:line="240" w:lineRule="auto"/>', font(10, INK))}${style('Footer', 'footer', '<w:spacing w:after="0"/><w:jc w:val="center"/>', font(9, SOFT))}<w:style w:type="character" w:styleId="CodeText"><w:name w:val="Code Text"/><w:rPr><w:rFonts w:ascii="Menlo" w:hAnsi="Menlo" w:cs="Menlo"/><w:sz w:val="19"/></w:rPr></w:style><w:style w:type="table" w:styleId="PlainTable"><w:name w:val="Plain Lines"/><w:basedOn w:val="TableNormal"/><w:tblPr><w:tblBorders>${line('top')}${line('bottom')}${line('insideH')}</w:tblBorders><w:tblCellMar><w:left w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style></w:styles>`;
}

/** One kind of bullets, and a list with numbers of its own for each one in the text. */
function numbering(starts: readonly number[]): string {
  const level = (i: number, format: string, text: string, start: number): string =>
    `<w:lvl w:ilvl="${i}"><w:start w:val="${start}"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${text}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${397 * (i + 1)}" w:hanging="397"/></w:pPr></w:lvl>`;
  const levels = [0, 1, 2, 3, 4];
  const bullets = levels.map((i) => level(i, 'bullet', i % 2 === 0 ? '•' : '–', 1)).join('');
  const numbers = levels
    .map((i) => level(i, i % 2 === 0 ? 'decimal' : 'lowerLetter', `%${i + 1}.`, 1))
    .join('');
  const abstract = (id: number, inner: string): string =>
    `<w:abstractNum w:abstractNumId="${id}"><w:multiLevelType w:val="hybridMultilevel"/>${inner}</w:abstractNum>`;
  return `${XML}<w:numbering xmlns:w="${W}">${abstract(0, bullets)}${abstract(1, numbers)}<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>${starts
    .map(
      (start, i) =>
        `<w:num w:numId="${i + 2}"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="${start}"/></w:lvlOverride></w:num>`,
    )
    .join('')}</w:numbering>`;
}

/** Widths of the columns by their longest text, so that a narrow column of numbers takes no room from one of words. */
export function shares(rows: readonly (readonly string[])[], whole: number): number[] {
  const width = rows[0]?.length ?? 0;
  const wants = Array.from({ length: width }, (_, i) => {
    const texts = rows.map((r) => r[i] ?? '');
    const longest = Math.max(...texts.map((t) => Math.max(...t.split('\n').map((l) => l.length))));
    const word = Math.max(...texts.map((t) => Math.max(...t.split(/\s+/).map((w) => w.length))));
    return Math.max(4, Math.min(longest, 36), Math.min(word, 18)) + 2;
  });
  const sum = wants.reduce((a, b) => a + b, 0);
  const out = wants.map((w) => Math.floor((w / sum) * whole));
  out[out.length - 1] = whole - out.slice(0, -1).reduce((a, b) => a + b, 0);
  return out;
}

function tableOf(b: Extract<Block, { is: 'table' }>): string {
  const widths = shares(
    [b.header, ...b.rows].map((r) => r.map(textOf)),
    INSIDE,
  );
  const cell = (pieces: readonly Piece[], i: number, isHeader: boolean): string =>
    `<w:tc><w:tcPr><w:tcW w:w="${widths[i]}" w:type="dxa"/>${isHeader ? '<w:shd w:val="clear" w:color="auto" w:fill="E8EDF3"/><w:vAlign w:val="bottom"/>' : ''}</w:tcPr>${said('TableText', isHeader ? pieces.map((p) => ({ ...p, bold: true as const })) : pieces, `${isHeader ? '<w:keepNext/>' : ''}${b.right[i] === true ? '<w:jc w:val="right"/>' : ''}`)}</w:tc>`;
  const row = (cells: readonly (readonly Piece[])[], isHeader: boolean): string =>
    `<w:tr><w:trPr><w:cantSplit/>${isHeader ? '<w:tblHeader/>' : ''}</w:trPr>${cells.map((c, i) => cell(c, i, isHeader)).join('')}</w:tr>`;
  return `<w:tbl><w:tblPr><w:tblStyle w:val="PlainTable"/>${isFromRight(b.header.map(textOf).join(' ')) ? '<w:bidiVisual/>' : ''}<w:tblW w:w="${INSIDE}" w:type="dxa"/><w:tblLayout w:type="fixed"/><w:tblLook w:val="0420" w:firstRow="1" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr><w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>${row(b.header, true)}${b.rows.map((r) => row(r, false)).join('')}</w:tbl>${para('', '', '<w:spacing w:after="60" w:line="120" w:lineRule="exact"/>')}`;
}

/** Whether the first line is the title of the whole text: the only heading of the highest level. */
export const hasTitle = (blocks: readonly Block[]): boolean =>
  blocks[0]?.is === 'heading' &&
  blocks[0].level === 1 &&
  blocks.filter((b) => b.is === 'heading' && b.level === 1).length === 1;

/** A Word file from headings, texts, lists and tables, with styles that the owner can change (L45, rule 24). */
export function makeWord(markdown: string): Buffer {
  checkLetters(markdown);
  const blocks = blocksOf(markdown);
  if (blocks.length === 0) throw wrong('there is no text to write');
  const isTitled = hasTitle(blocks);
  const starts: number[] = [];
  let list = 0;
  const body = blocks.map((b, i) => {
    const last = blocks[i - 1];
    switch (b.is) {
      case 'heading': {
        // Under a title the parts begin at the first level.
        const level = Math.min(4, Math.max(1, isTitled ? b.level - 1 : b.level));
        return said(isTitled && i === 0 ? 'Title' : `Heading${level}`, b.pieces);
      }
      case 'paragraph':
        return said('', b.pieces);
      case 'item': {
        if (
          b.number !== null &&
          (last?.is !== 'item' || (b.level === 0 && last.level === 0 && last.number === null))
        )
          list = starts.push(b.number) + 1;
        const id = b.number === null ? 1 : list === 0 ? (list = starts.push(b.number) + 1) : list;
        const isLast = blocks[i + 1]?.is !== 'item';
        return said(
          'ListParagraph',
          b.pieces,
          `<w:numPr><w:ilvl w:val="${b.level}"/><w:numId w:val="${id}"/></w:numPr>${isLast ? '<w:spacing w:after="140"/><w:contextualSpacing w:val="0"/>' : ''}`,
        );
      }
      case 'table':
        return tableOf(b);
      case 'quote':
        return said('Quote', b.pieces);
      case 'code':
        return (
          b.lines.map((l) => para('Code', runs([{ text: l }]))).join('') +
          para('', '', '<w:spacing w:after="60" w:line="120" w:lineRule="exact"/>')
        );
      case 'rule':
        return para(
          '',
          '',
          `<w:pBdr><w:bottom w:val="single" w:sz="4" w:space="1" w:color="${LINE}"/></w:pBdr>`,
        );
      case 'picture':
        throw wrong('a picture goes into a PDF here, and into no Word file');
      case 'page':
        return '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
    }
  });
  const isLong = markdown.length > LONG;
  const footer = `${XML}<w:ftr xmlns:w="${W}">${para('Footer', '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>')}</w:ftr>`;
  const section = `<w:sectPr>${isLong ? '<w:footerReference w:type="default" r:id="foot"/>' : ''}<w:pgSz w:w="${PAGE.width}" w:h="${PAGE.height}"/><w:pgMar w:top="${PAGE.edge}" w:right="${PAGE.edge}" w:bottom="${PAGE.edge}" w:left="${PAGE.edge}" w:header="709" w:footer="709" w:gutter="0"/></w:sectPr>`;
  const first = blocks[0];
  const title = isTitled && first?.is === 'heading' ? textOf(first.pieces) : '';
  return writeZip([
    [
      '[Content_Types].xml',
      typesOf([
        ['word/document.xml', 'wordprocessingml.document.main'],
        ['word/styles.xml', 'wordprocessingml.styles'],
        ['word/numbering.xml', 'wordprocessingml.numbering'],
        ['word/settings.xml', 'wordprocessingml.settings'],
        ...(isLong ? [['word/footer1.xml', 'wordprocessingml.footer'] as const] : []),
      ]).replace(
        '</Types>',
        '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>',
      ),
    ],
    ['_rels/.rels', withCore(relsOf([['r1', 'officeDocument', 'word/document.xml']]))],
    ['docProps/core.xml', coreOf(title)],
    [
      'word/document.xml',
      `${XML}<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${body.join('')}${section}</w:body></w:document>`,
    ],
    [
      'word/_rels/document.xml.rels',
      relsOf([
        ['st', 'styles', 'styles.xml'],
        ['nu', 'numbering', 'numbering.xml'],
        ['se', 'settings', 'settings.xml'],
        ...(isLong ? [['foot', 'footer', 'footer1.xml'] as const] : []),
      ]),
    ],
    ['word/styles.xml', styles()],
    ['word/numbering.xml', numbering(starts)],
    [
      'word/settings.xml',
      `${XML}<w:settings xmlns:w="${W}"><w:zoom w:percent="100"/><w:defaultTabStop w:val="709"/><w:characterSpacingControl w:val="doNotCompress"/><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>`,
    ],
    ...(isLong ? [['word/footer1.xml', footer] as const] : []),
  ]);
}

/** What a list of files shows of it. Without a date or a name, so that the same text gives the same bytes. */
export const coreOf = (title: string): string =>
  `${XML}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${inTag(title)}</dc:title></cp:coreProperties>`;
export const withCore = (rels: string): string =>
  rels.replace(
    '</Relationships>',
    '<Relationship Id="core" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>',
  );
