import { wrong } from '../limits.ts';
import { escaped, writeZip } from '../patch/zip.ts';
import { XML, inTag, relsOf, typesOf } from './book.ts';
import { areFigures, checkLetters, isFromRight, linesIn } from './letters.ts';
import { type Piece, piecesOf, textOf } from './markdown.ts';
import { MOST_SLIDES, type NewSlide } from './spec.ts';
import { coreOf, shares, withCore } from './word.ts';

const NAMES =
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
/** 13.33 by 7.5 inches, in the units of these files: 12,700 for a point. */
const [WIDTH, HEIGHT, POINT] = [12_192_000, 6_858_000, 12_700];
const EDGE = 838_200;
const INSIDE = WIDTH - 2 * EDGE;
const TITLE = { x: EDGE, y: 457_200, w: INSIDE, h: 990_600 };
const BODY = { x: EDGE, y: 1_600_200, w: INSIDE, h: 4_572_000 };
interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
const MOST_ROWS = 14;
const MOST_COLUMNS = 8;
/** Signs of all bullets together that a slide holds at a size that is read from the back of a room. */
const MOST_SIGNS = 900;
const MOST_LINES = 12;

const place = ({ x, y, w, h }: Box): string =>
  `<a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm>`;
const fill = (color: string): string => `<a:solidFill><a:schemeClr val="${color}"/></a:solidFill>`;
const GROUP =
  '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
/** A box of a kind that the slide, its layout and the master have in common. */
const shape = (
  id: number,
  name: string,
  kind: string,
  o: { box?: Box; text: string; body?: string },
): string =>
  `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph ${kind}/></p:nvPr></p:nvSpPr><p:spPr>${o.box === undefined ? '' : place(o.box)}</p:spPr><p:txBody>${o.body ?? '<a:bodyPr/>'}<a:lstStyle/>${o.text}</p:txBody></p:sp>`;
const runs = (pieces: readonly Piece[], more = ''): string =>
  pieces
    .flatMap((p) => p.text.split('\n').map((text, i) => ({ ...p, text, breaks: i > 0 })))
    .map(
      (p) =>
        `${p.breaks ? '<a:br/>' : ''}<a:r><a:rPr lang="en-US"${p.bold === true ? ' b="1"' : ''}${p.italic === true ? ' i="1"' : ''}${more} dirty="0"/><a:t>${escaped(p.text)}</a:t></a:r>`,
    )
    .join('');
/** A text whose first letter is written from right to left stands on that side. */
const wayOf = (text: string): string => (isFromRight(text) ? ' algn="r" rtl="1"' : '');
const line = (text: string, o: { level?: number; size?: number; before?: number } = {}): string => {
  const { level = 0, size, before } = o;
  const attributes = `${level === 0 ? '' : ` lvl="${level}"`}${wayOf(text)}`;
  const room =
    before === undefined ? '' : `<a:spcBef><a:spcPts val="${Math.round(before * 100)}"/></a:spcBef>`;
  const looks = size === undefined ? '' : ` sz="${Math.round(size * 100)}"`;
  return `<a:p>${attributes === '' && room === '' ? '' : `<a:pPr${attributes}>${room}</a:pPr>`}${runs(piecesOf(text), looks)}</a:p>`;
};
const tree = (tag: string, inner: string, after = '', more = ''): string =>
  `${XML}<p:${tag} ${NAMES}${more}><p:cSld>${inner}</p:cSld>${after}</p:${tag}>`;
const OWN_COLORS = '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>';
const COLORS =
  '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>';

function theme(): string {
  const color = (tag: string, value: string): string => `<a:${tag}><a:srgbClr val="${value}"/></a:${tag}>`;
  const flat = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  const three = (inner: string): string => inner.repeat(3);
  const font = (tag: string): string =>
    `<a:${tag}><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/></a:${tag}>`;
  return `${XML}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Plain"><a:themeElements><a:clrScheme name="Plain">${color('dk1', '1F2933')}${color('lt1', 'FFFFFF')}${color('dk2', '243B53')}${color('lt2', 'E8EDF3')}${color('accent1', '2F6690')}${color('accent2', 'D9822B')}${color('accent3', '3A7D44')}${color('accent4', 'A23B72')}${color('accent5', '627D98')}${color('accent6', '8A6D3B')}${color('hlink', '2F6690')}${color('folHlink', '627D98')}</a:clrScheme><a:fontScheme name="Plain">${font('majorFont')}${font('minorFont')}</a:fontScheme><a:fmtScheme name="Plain"><a:fillStyleLst>${three(flat)}</a:fillStyleLst><a:lnStyleLst>${three(`<a:ln w="9525">${flat}</a:ln>`)}</a:lnStyleLst><a:effectStyleLst>${three('<a:effectStyle><a:effectLst/></a:effectStyle>')}</a:effectStyleLst><a:bgFillStyleLst>${three(flat)}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;
}

function master(): string {
  const level = (n: number, size: number, sign: string): string =>
    `<a:lvl${n}pPr marL="${228_600 + 342_900 * (n - 1)}" indent="-228600" algn="l"><a:lnSpc><a:spcPct val="100000"/></a:lnSpc><a:spcBef><a:spcPts val="${n === 1 ? 1000 : 500}"/></a:spcBef><a:buClr><a:schemeClr val="accent1"/></a:buClr><a:buFont typeface="Arial"/><a:buChar char="${sign}"/><a:defRPr sz="${size}">${fill('tx1')}<a:latin typeface="+mn-lt"/></a:defRPr></a:lvl${n}pPr>`;
  const plain = (n: number): string =>
    `<a:lvl${n}pPr><a:defRPr sz="1800">${fill('tx1')}<a:latin typeface="+mn-lt"/></a:defRPr></a:lvl${n}pPr>`;
  return tree(
    'sldMaster',
    `<p:bg><p:bgPr>${fill('bg1')}<a:effectLst/></p:bgPr></p:bg><p:spTree>${GROUP}${shape(2, 'Title', 'type="title"', { box: TITLE, body: '<a:bodyPr anchor="b"><a:normAutofit/></a:bodyPr>', text: line('Title') })}${shape(3, 'Text', 'type="body" idx="1"', { box: BODY, body: '<a:bodyPr><a:normAutofit/></a:bodyPr>', text: line('Text') })}${shape(4, 'Number', 'type="sldNum" sz="quarter" idx="4"', { box: { x: WIDTH - EDGE - 914_400, y: 6_356_350, w: 914_400, h: 304_800 }, body: '<a:bodyPr anchor="ctr"/>', text: NUMBER })}</p:spTree>`,
    `${COLORS}<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="l1"/><p:sldLayoutId id="2147483650" r:id="l2"/><p:sldLayoutId id="2147483651" r:id="l3"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle><a:lvl1pPr algn="l"><a:lnSpc><a:spcPct val="90000"/></a:lnSpc><a:buNone/><a:defRPr sz="3200" b="1">${fill('tx2')}<a:latin typeface="+mj-lt"/></a:defRPr></a:lvl1pPr></p:titleStyle><p:bodyStyle>${level(1, 2200, '•')}${level(2, 1900, '–')}${level(3, 1700, '•')}</p:bodyStyle><p:otherStyle>${plain(1)}</p:otherStyle></p:txStyles>`,
  );
}
/** The app counts anew. What stands there is for a viewer that does not. */
const numberText = (n: string): string =>
  `<a:p><a:pPr algn="r"/><a:fld id="{B6F15528-21DE-4FAA-801E-634DDDAF4B2B}" type="slidenum"><a:rPr lang="en-US" sz="1100"><a:solidFill><a:schemeClr val="accent5"/></a:solidFill></a:rPr><a:t>${n}</a:t></a:fld></a:p>`;
const NUMBER = numberText('‹#›');
const number = (id: number, n = NUMBER): string =>
  shape(id, 'Number', 'type="sldNum" sz="quarter" idx="4"', { text: n });

const OPENS = {
  title: { x: EDGE, y: 2_057_400, w: INSIDE, h: 1_371_600 },
  sub: { x: EDGE, y: 3_581_400, w: INSIDE, h: 1_143_000 },
};
const layouts = (): string[] => [
  tree(
    'sldLayout',
    `<p:spTree>${GROUP}${shape(2, 'Title', 'type="ctrTitle"', { box: OPENS.title, body: '<a:bodyPr anchor="b"><a:normAutofit/></a:bodyPr>', text: line('Title') }).replace('<a:lstStyle/>', '<a:lstStyle><a:lvl1pPr><a:defRPr sz="4400" b="1"/></a:lvl1pPr></a:lstStyle>')}${shape(3, 'Subtitle', 'type="subTitle" idx="1"', { box: OPENS.sub, text: line('Subtitle') }).replace('<a:lstStyle/>', `<a:lstStyle><a:lvl1pPr marL="0" indent="0"><a:buNone/><a:defRPr sz="2200">${fill('accent5')}</a:defRPr></a:lvl1pPr></a:lstStyle>`)}</p:spTree>`,
    OWN_COLORS,
    ' type="title" preserve="1"',
  ).replace('<p:cSld>', '<p:cSld name="Title Slide">'),
  tree(
    'sldLayout',
    `<p:spTree>${GROUP}${shape(2, 'Title', 'type="title"', { text: line('Title') })}${shape(3, 'Text', 'idx="1"', { text: line('Text') })}${number(4)}</p:spTree>`,
    OWN_COLORS,
    ' type="obj" preserve="1"',
  ).replace('<p:cSld>', '<p:cSld name="Title and Content">'),
  tree(
    'sldLayout',
    `<p:spTree>${GROUP}${shape(2, 'Title', 'type="title"', { text: line('Title') })}${number(3)}</p:spTree>`,
    OWN_COLORS,
    ' type="titleOnly" preserve="1"',
  ).replace('<p:cSld>', '<p:cSld name="Title Only">'),
];

/** The sizes of letters that are tried in turn, in points: the largest that fits is taken, and nothing smaller. */
const TITLES = [32, 28, 24];
const OPENINGS = [44, 36, 30];
const SUBTITLES = [22, 18];
const TABLES = [16, 14, 13, 12];
/** What a box keeps free on each side, and a line of letters with the room around it, in points and in sizes. */
const [ASIDE, ABOVE, LEAD] = [7.2, 3.6, 1.16];
/** Lines of a slide: how large the letters of the three levels are, the room before each line, and where it begins. */
const LEVELS = [
  { size: 22, before: 10, from: 18 },
  { size: 19, before: 5, from: 45 },
  { size: 17, before: 5, from: 72 },
] as const;
const SCALES = [
  { letters: 1, before: 1 },
  { letters: 0.9, before: 0.8 },
  { letters: 0.82, before: 0.6 },
] as const;
type Scale = (typeof SCALES)[number];

const levelOf = (b: string): 0 | 1 | 2 => Math.min(2, (/^ */.exec(b)?.[0].length ?? 0) >> 1) as 0 | 1 | 2;
const bare = (b: string): string => b.trim().replace(/^[-*•]\s+/, '');
const plainOf = (text: string): string => textOf(piecesOf(text));
const heightOfLines = (bullets: readonly string[], { letters, before }: Scale): number =>
  bullets.reduce((sum, b, i) => {
    const level = LEVELS[levelOf(b)];
    const size = level.size * letters;
    const lines = linesIn(plainOf(bare(b)), size, INSIDE / POINT - 2 * ASIDE - level.from);
    return sum + lines * size * LEAD + (i === 0 ? 0 : level.before * before);
  }, 2 * ABOVE);

interface TableSize {
  size: number;
  /** Of each row, in points. */
  heights: number[];
}
/** The largest letters at which the table fits into so many points of height. */
function sizeOfTable(rows: readonly (readonly string[])[], room: number): TableSize | null {
  const widths = shares(rows, INSIDE);
  for (const size of TABLES)
    for (const airy of [2.1, 1.7]) {
      const heights = rows.map((r, n) => {
        const most = Math.max(
          ...r.map((c, i) => linesIn(plainOf(c), size, (widths[i] ?? 0) / POINT - 2 * ASIDE, n === 0)),
        );
        return Math.max(most * size * LEAD + 2 * ABOVE, size * airy);
      });
      if (heights.reduce((a, b) => a + b, 0) <= room) return { size, heights };
    }
  return null;
}
/** The largest of these sizes at which a text stands in its box. */
const sizeIn = (text: string, sizes: readonly number[], box: Box, isBold: boolean): number | null =>
  sizes.find(
    (size) =>
      linesIn(plainOf(text), size, box.w / POINT - 2 * ASIDE, isBold) * size * LEAD * (isBold ? 0.9 : 1) +
        2 * ABOVE <=
      box.h / POINT,
  ) ?? null;

interface Fit {
  scale: Scale;
  /** The room that the lines take, in points. */
  lines: number;
  table: TableSize | null;
}
/** How the lines and the table of a slide stand together. Null: not at a size that can be read. */
function fitOf(bullets: readonly string[], table: readonly (readonly string[])[]): Fit | null {
  const room = BODY.h / POINT;
  for (const scale of SCALES) {
    const lines = bullets.length === 0 ? 0 : heightOfLines(bullets, scale);
    if (table.length === 0) {
      if (lines <= room) return { scale, lines, table: null };
      continue;
    }
    const under = lines === 0 ? 0 : lines + 12;
    const size = sizeOfTable(table, room - under);
    if (size !== null) return { scale, lines: under, table: size };
  }
  return null;
}

function tableOf(rows: readonly (readonly string[])[], id: number, box: Box, fit: TableSize): string {
  const widths = shares(rows, box.w);
  const size = fit.size * 100;
  const heights = fit.heights.map((h) => Math.round(h * POINT));
  const right = widths.map((_, i) => areFigures(rows.slice(1).map((r) => r[i] ?? '')));
  const edge = (side: string, on: string | null): string =>
    on === null ? `<a:${side} w="0"><a:noFill/></a:${side}>` : `<a:${side} w="9525">${fill(on)}</a:${side}>`;
  const cell = (text: string, i: number, isHeader: boolean): string =>
    `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:pPr${right[i] === true ? ' algn="r"' : wayOf(text)}/>${runs(isHeader ? piecesOf(text).map((p) => ({ ...p, bold: true as const })) : piecesOf(text), ` sz="${size}"`)}</a:p></a:txBody><a:tcPr anchor="ctr">${edge('lnL', null)}${edge('lnR', null)}${edge('lnT', null)}${edge('lnB', isHeader ? 'accent5' : 'bg2')}${isHeader ? fill('bg2') : '<a:noFill/>'}</a:tcPr></a:tc>`;
  return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Table"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="${box.x}" y="${box.y}"/><a:ext cx="${box.w}" cy="${heights.reduce((a, b) => a + b, 0)}"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1"${isFromRight((rows[0] ?? []).join(' ')) ? ' rtl="1"' : ''}/><a:tblGrid>${widths.map((w) => `<a:gridCol w="${w}"/>`).join('')}</a:tblGrid>${rows.map((r, n) => `<a:tr h="${heights[n]}">${r.map((c, i) => cell(c, i, n === 0)).join('')}</a:tr>`).join('')}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
}

/** What does not fit on a slide would run over its edge, so it is refused with the advice to part it. */
function check(s: NewSlide, n: number): void {
  const at = `slide ${n}`;
  if (s.title.trim() === '') throw wrong(`${at} has no title`);
  checkLetters([s.title, s.subtitle, ...(s.bullets ?? []), ...(s.table ?? []).flat(), s.notes].join(' '));
  const bullets = s.bullets ?? [];
  if (bullets.length > MOST_LINES || bullets.join('').length > MOST_SIGNS)
    throw wrong(
      `${at} holds more than ${MOST_LINES} lines or ${MOST_SIGNS} signs, which nobody can read in a room. Part it into two`,
    );
  const { table = [] } = s;
  const width = table[0]?.length ?? 0;
  if (table.some((r) => r.length !== width)) throw wrong(`${at}: the rows of its table are not equally long`);
  if (table.length > MOST_ROWS || width > MOST_COLUMNS)
    throw wrong(
      `${at}: its table has more than ${MOST_ROWS} rows or ${MOST_COLUMNS} columns. Show the lines that count, or part it`,
    );
  if (s.subtitle !== undefined && (bullets.length > 0 || table.length > 0))
    throw wrong(`${at}: subtitle is for a slide that opens a part, and has no bullets or table beside it`);
  const [titles, box] = isOpening(s) ? [OPENINGS, OPENS.title] : [TITLES, TITLE];
  if (sizeIn(s.title, titles, box, true) === null)
    throw wrong(`${at}: its title is too long for two lines. Say it shorter`);
  if (s.subtitle !== undefined && sizeIn(s.subtitle, SUBTITLES, OPENS.sub, false) === null)
    throw wrong(`${at}: its subtitle does not fit under the title. Say it shorter`);
  if (fitOf(bullets, table) === null)
    throw wrong(
      `${at}: what it holds is higher than the slide at a size that can be read. Say it shorter, or part it into two`,
    );
}
const isOpening = ({ bullets = [], table = [] }: NewSlide): boolean =>
  bullets.length === 0 && table.length === 0;

function slideOf(s: NewSlide, index: number): { xml: string; layout: 1 | 2 | 3 } {
  const { bullets = [], table = [] } = s;
  const count = number(4, numberText(String(index + 1)));
  const slide = (inner: string): string => tree('sld', `<p:spTree>${GROUP}${inner}</p:spTree>`, OWN_COLORS);
  /** The size is stated only where it is not that of the master, which the owner can change. */
  const fitted = (text: string, sizes: readonly number[], box: Box, isBold: boolean): string => {
    const size = sizeIn(text, sizes, box, isBold) ?? sizes[0];
    return line(text, size === undefined || size === sizes[0] ? {} : { size });
  };
  if (isOpening(s))
    return {
      layout: 1,
      xml: slide(
        shape(2, 'Title', 'type="ctrTitle"', { text: fitted(s.title, OPENINGS, OPENS.title, true) }) +
          (s.subtitle === undefined
            ? ''
            : shape(3, 'Subtitle', 'type="subTitle" idx="1"', {
                text: fitted(s.subtitle, SUBTITLES, OPENS.sub, false),
              })),
      ),
    };
  const title = shape(2, 'Title', 'type="title"', { text: fitted(s.title, TITLES, TITLE, true) });
  const fit = fitOf(bullets, table);
  if (fit === null) throw wrong(`slide ${index + 1} holds more than fits`);
  const { scale } = fit;
  const lines = bullets
    .map((b) => {
      const level = levelOf(b);
      const { size, before } = LEVELS[level];
      const own = scale === SCALES[0] ? {} : { size: size * scale.letters, before: before * scale.before };
      return line(bare(b), { level, ...own });
    })
    .join('');
  if (fit.table === null)
    return { layout: 2, xml: slide(`${title}${shape(3, 'Text', 'idx="1"', { text: lines })}${count}`) };
  // The lines stand over the table and take the room that they need.
  const room = Math.round(fit.lines * POINT);
  const text = room === 0 ? '' : shape(3, 'Text', 'idx="1"', { box: { ...BODY, h: room }, text: lines });
  return {
    layout: room === 0 ? 3 : 2,
    xml: slide(
      `${title}${text}${tableOf(table, 5, { ...BODY, y: BODY.y + room, h: BODY.h - room }, fit.table)}${count}`,
    ),
  };
}

/** A deck from titles, lines and tables, in the wide form, with a master that the owner can restyle (L45, rule 24). */
export function makeDeck(slides: readonly NewSlide[]): Buffer {
  if (slides.length === 0) throw wrong('a deck needs at least one slide');
  if (slides.length > MOST_SLIDES) throw wrong(`a deck of more than ${MOST_SLIDES} slides is not made here`);
  slides.forEach((s, i) => check(s, i + 1));
  const made = slides.map(slideOf);
  const noted = slides.flatMap((s, i) =>
    s.notes === undefined || s.notes.trim() === '' ? [] : [{ n: i + 1, text: s.notes }],
  );
  const hasNotes = noted.length > 0;
  const page = { x: 685_800, y: 4_400_550, w: 5_486_400, h: 3_600_450 };
  const picture = `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr><p:spPr>${place({ x: 685_800, y: 1_143_000, w: 5_486_400, h: 3_086_100 })}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr></p:sp>`;
  const parts: [string, string][] = [
    [
      'ppt/presentation.xml',
      `${XML}<p:presentation ${NAMES}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="m"/></p:sldMasterIdLst>${hasNotes ? '<p:notesMasterIdLst><p:notesMasterId r:id="nm"/></p:notesMasterIdLst>' : ''}<p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="s${i + 1}"/>`).join('')}</p:sldIdLst><p:sldSz cx="${WIDTH}" cy="${HEIGHT}"/><p:notesSz cx="${HEIGHT}" cy="9144000"/></p:presentation>`,
    ],
    [
      'ppt/_rels/presentation.xml.rels',
      relsOf([
        ['m', 'slideMaster', 'slideMasters/slideMaster1.xml'],
        ...(hasNotes ? [['nm', 'notesMaster', 'notesMasters/notesMaster1.xml'] as const] : []),
        ...slides.map((_, i) => [`s${i + 1}`, 'slide', `slides/slide${i + 1}.xml`] as const),
        ['t', 'theme', 'theme/theme1.xml'],
      ]),
    ],
    ['ppt/theme/theme1.xml', theme()],
    ['ppt/slideMasters/slideMaster1.xml', master()],
    [
      'ppt/slideMasters/_rels/slideMaster1.xml.rels',
      relsOf([
        ...[1, 2, 3].map((n) => [`l${n}`, 'slideLayout', `../slideLayouts/slideLayout${n}.xml`] as const),
        ['t', 'theme', '../theme/theme1.xml'],
      ]),
    ],
    ...layouts().flatMap((xml, i): [string, string][] => [
      [`ppt/slideLayouts/slideLayout${i + 1}.xml`, xml],
      [
        `ppt/slideLayouts/_rels/slideLayout${i + 1}.xml.rels`,
        relsOf([['m', 'slideMaster', '../slideMasters/slideMaster1.xml']]),
      ],
    ]),
    ...made.flatMap(({ xml, layout }, i): [string, string][] => [
      [`ppt/slides/slide${i + 1}.xml`, xml],
      [
        `ppt/slides/_rels/slide${i + 1}.xml.rels`,
        relsOf([
          ['l', 'slideLayout', `../slideLayouts/slideLayout${layout}.xml`],
          ...(noted.some((x) => x.n === i + 1)
            ? [['n', 'notesSlide', `../notesSlides/notesSlide${i + 1}.xml`] as const]
            : []),
        ]),
      ],
    ]),
    ...(hasNotes
      ? ([
          [
            'ppt/notesMasters/notesMaster1.xml',
            tree(
              'notesMaster',
              `<p:bg><p:bgPr>${fill('bg1')}<a:effectLst/></p:bgPr></p:bg><p:spTree>${GROUP}${picture}${shape(3, 'Notes', 'type="body" idx="1"', { box: page, text: line('Notes') })}</p:spTree>`,
              COLORS,
            ),
          ],
          ['ppt/notesMasters/_rels/notesMaster1.xml.rels', relsOf([['t', 'theme', '../theme/theme2.xml']])],
          ['ppt/theme/theme2.xml', theme()],
        ] as [string, string][])
      : []),
    ...noted.flatMap(({ n, text }): [string, string][] => [
      [
        `ppt/notesSlides/notesSlide${n}.xml`,
        tree(
          'notes',
          `<p:spTree>${GROUP}${picture.replace(/<p:spPr>[^]*<\/p:spPr>/, '<p:spPr/>')}${shape(
            3,
            'Notes',
            'type="body" idx="1"',
            {
              text: text
                .split('\n')
                .map((l) => line(l))
                .join(''),
            },
          )}</p:spTree>`,
          OWN_COLORS,
        ),
      ],
      [
        `ppt/notesSlides/_rels/notesSlide${n}.xml.rels`,
        relsOf([
          ['m', 'notesMaster', '../notesMasters/notesMaster1.xml'],
          ['s', 'slide', `../slides/slide${n}.xml`],
        ]),
      ],
    ]),
  ];
  const kinds: [RegExp, string][] = [
    [/^ppt\/presentation\.xml$/, 'presentationml.presentation.main'],
    [/^ppt\/theme\//, 'theme'],
    [/^ppt\/slideMasters\/[^/]*$/, 'presentationml.slideMaster'],
    [/^ppt\/slideLayouts\/[^/]*$/, 'presentationml.slideLayout'],
    [/^ppt\/slides\/[^/]*$/, 'presentationml.slide'],
    [/^ppt\/notesMasters\/[^/]*$/, 'presentationml.notesMaster'],
    [/^ppt\/notesSlides\/[^/]*$/, 'presentationml.notesSlide'],
  ];
  const types = parts.flatMap(([name]) => {
    const kind = kinds.find(([at]) => at.test(name));
    return kind === undefined ? [] : [[name, kind[1]] as const];
  });
  return writeZip([
    [
      '[Content_Types].xml',
      typesOf(types).replace(
        '</Types>',
        '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>',
      ),
    ],
    ['_rels/.rels', withCore(relsOf([['r1', 'officeDocument', 'ppt/presentation.xml']]))],
    ['docProps/core.xml', coreOf(inTag(textOf(piecesOf(slides[0]?.title ?? ''))).replaceAll('&amp;', '&'))],
    ...parts,
  ]);
}
