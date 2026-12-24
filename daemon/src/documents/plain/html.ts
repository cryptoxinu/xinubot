import type { PlainText } from '../csv/read.ts';
import { ABOVE, LEFT, joinedNote, spanOf } from '../spans.ts';
import { plural } from '../telling.ts';
import type { Doc, Unit } from '../text.ts';

/** Whether a text is a web page, whatever its name says. */
export const isHtml = (head: string): boolean =>
  /^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[^]*?-->\s*)*<(?:!doctype\s+html|html|head|body|table|div|meta|title)\b/i.test(
    head,
  );

const ENTITIES: Record<string, string> = {
  ...{
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
    shy: '',
    euro: '€',
    pound: '£',
    yen: '¥',
  },
  ...{
    cent: '¢',
    copy: '©',
    reg: '®',
    trade: '™',
    deg: '°',
    middot: '·',
    bull: '•',
    hellip: '…',
    times: '×',
  },
  ...{ ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»' },
  ...{ auml: 'ä', ouml: 'ö', uuml: 'ü', Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', szlig: 'ß', minus: '−', sect: '§' },
  ...{ eacute: 'é', egrave: 'è', ecirc: 'ê', agrave: 'à', acirc: 'â', ccedil: 'ç', ocirc: 'ô', ntilde: 'ñ' },
  ...{ aacute: 'á', iacute: 'í', oacute: 'ó', uacute: 'ú', atilde: 'ã', otilde: 'õ', thinsp: ' ', ensp: ' ' },
};
const unescaped = (text: string): string =>
  text.replaceAll(
    /&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,8}\d?));/gi,
    (all, ten?: string, hex?: string, name?: string) => {
      if (name !== undefined) return ENTITIES[name] ?? all;
      const code = ten === undefined ? parseInt(hex ?? '', 16) : Number(ten);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
    },
  );

/** Nothing inside these is text for a reader. */
const SILENT = new Set(['script', 'style', 'template', 'noscript', 'svg', 'iframe', 'object', 'select']);
const BLOCKS = new Set(
  (
    'p div li ul ol dl dt dd br hr section article header footer nav main aside address blockquote pre form ' +
    'fieldset figure figcaption table caption body title h1 h2 h3 h4 h5 h6 details summary'
  ).split(' '),
);
/** One tag, or what stands for none. The longest thing is found by its end, so a page is read once from end to end. */
const TAG = /<(\/?)([a-z][a-z0-9]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/iy;
const attribute = (all: string, name: string): string | undefined =>
  new RegExp(String.raw`\b${name}\s*=\s*["']?(\d+)`, 'i').exec(all)?.[1];

interface Table {
  number: number;
  rows: number;
  row: string[] | null;
  cell: string | null;
  span: { across: number; down: number };
  /** For each column, in how many more rows the cell above goes on. */
  down: number[];
}

/** The paragraphs, headings and tables of a web page. Nothing is run or loaded. */
export function openHtml(html: string, { doubts, notes }: Pick<PlainText, 'doubts' | 'notes'>): Doc {
  const units: Unit[] = [];
  const tables: Table[] = [];
  let [text, level, paragraphs, tableCount, scripts, pictures, joined, fields] = [
    ...(['', 0, 0, 0, 0, 0, 0, 0] as const),
  ] as [string, number, number, number, number, number, number, number];
  const said = (): string => {
    const t = unescaped(text).replaceAll(/\s+/g, ' ').trim();
    text = '';
    return t;
  };
  const end = (): void => {
    const t = said();
    const cell = tables.at(-1);
    if (t === '') return;
    if (cell?.cell != null) cell.cell += `${cell.cell === '' ? '' : ' '}${t}`;
    else units.push({ at: `p${++paragraphs}`, text: t, ...(level === 0 ? {} : { level }) });
  };
  const endCell = (t: Table): void => {
    if (t.row === null || t.cell === null) return;
    end();
    const { across, down } = t.span;
    skipJoined(t);
    for (let i = 0; i < across; i++) {
      if (i > 0) joined++;
      t.row.push(i === 0 ? t.cell : LEFT);
      if (down > 1) t.down[t.row.length - 1] = down - 1;
    }
    t.cell = null;
  };
  /** Places that a cell from above takes. */
  const skipJoined = (t: Table): void => {
    while (t.row !== null && (t.down[t.row.length] ?? 0) > 0) {
      t.down[t.row.length] = (t.down[t.row.length] ?? 1) - 1;
      t.row.push(ABOVE);
      joined++;
    }
  };
  const endRow = (t: Table): void => {
    endCell(t);
    if (t.row === null) return;
    skipJoined(t);
    t.rows++;
    const row = `| ${t.row.join(' | ')} |`;
    const isEmpty = t.row.every((c) => c === '' || c === LEFT || c === ABOVE);
    t.row = null;
    if (isEmpty) return;
    const outer = tables.at(-2);
    if (outer?.cell != null) outer.cell += `${outer.cell === '' ? '' : ' '}${row}`;
    else units.push({ at: `t${t.number}r${t.rows}`, text: row });
  };
  const open = (name: string, more: string): void => {
    const t = tables.at(-1);
    if (name === 'table')
      tables.push({
        ...{ number: ++tableCount, rows: 0, row: null, cell: null, span: { across: 1, down: 1 }, down: [] },
      });
    else if (name === 'tr' && t !== undefined) {
      endRow(t);
      t.row = [];
    } else if ((name === 'td' || name === 'th') && t !== undefined) {
      endCell(t);
      t.row ??= [];
      t.cell = '';
      t.span = { across: spanOf(attribute(more, 'colspan')), down: spanOf(attribute(more, 'rowspan')) };
    } else if (name === 'img') pictures++;
    else if (name === 'input' || name === 'textarea') fields++;
    else if (/^h[1-6]$/.test(name)) level = Number(name[1]);
  };
  const shut = (name: string): void => {
    const t = tables.at(-1);
    if (name === 'table' && t !== undefined) {
      endRow(t);
      tables.pop();
    } else if (name === 'tr' && t !== undefined) endRow(t);
    else if ((name === 'td' || name === 'th') && t !== undefined) endCell(t);
    else if (/^h[1-6]$/.test(name)) level = 0;
  };
  let at = 0;
  while (at < html.length) {
    const next = html.indexOf('<', at);
    if (next < 0) {
      text += html.slice(at);
      break;
    }
    text += html.slice(at, next);
    if (html.startsWith('<!--', next)) {
      const to = html.indexOf('-->', next + 4);
      at = to < 0 ? html.length : to + 3;
      continue;
    }
    TAG.lastIndex = next;
    const m = TAG.exec(html);
    if (m === null) {
      // A declaration, or a sign in the text.
      const to = /^<[!?]/.test(html.slice(next, next + 2)) ? html.indexOf('>', next) : next;
      if (to === next) text += '<';
      at = to < 0 ? html.length : to + 1;
      continue;
    }
    at = TAG.lastIndex;
    const [, slash, tag = '', more = ''] = m;
    const name = tag.toLowerCase();
    if (slash === '' && SILENT.has(name) && !more.endsWith('/')) {
      if (name === 'script') scripts++;
      const close = new RegExp(`</${name}`, 'gi');
      close.lastIndex = at;
      at = close.exec(html)?.index ?? html.length;
      continue;
    }
    if (BLOCKS.has(name)) end();
    if (slash === '') open(name, more);
    else shut(name);
  }
  end();
  while (tables.length > 0) shut('table');
  const isBare = units.length === 0;
  return {
    ...{ kind: 'html', count: units.length, numbered: null, comments: [] },
    unit: (i) => Promise.resolve(units[i] ?? { at: '', text: '' }),
    outline: () => Promise.resolve(units.filter((u) => u.level !== undefined)),
    doubts: [
      ...doubts,
      ...(pictures > 0
        ? [`${plural(pictures, 'picture')} of the page ${pictures === 1 ? 'was' : 'were'} not read.`]
        : []),
      ...(fields > 0
        ? [`${plural(fields, 'field')} of a form ${fields === 1 ? 'was' : 'were'} not read.`]
        : []),
      ...(isBare ? [`The page holds no text of its own; ${plural(scripts, 'script')} may make it.`] : []),
    ],
    notes: [
      ...notes,
      ...(scripts > 0 && !isBare ? [`${plural(scripts, 'script')} of the page did not run.`] : []),
      ...(joined > 0 ? [joinedNote(joined)] : []),
    ],
  };
}
