import { broken } from '../limits.ts';
import type { Package } from '../package.ts';
import { Lost, type LostKind } from '../lost.ts';
import { ABOVE, LEFT, joinedNote, spanOf, spread } from '../spans.ts';
import { plural } from '../telling.ts';
import type { Doc, Remark, Unit } from '../text.ts';
import { Gathered } from '../xml.ts';

const isOff = (v: string | undefined): boolean => v === '0' || v === 'false' || v === 'off';

/** What a style gives to its paragraphs: the level of a heading, by the name that Word gives it in every language. */
interface Style {
  level?: number;
  /** The list that numbers them. */
  list?: ListPlace;
}
interface ListPlace {
  id: string;
  level: string;
}
async function readStyles(p: Package, part: string | null): Promise<Map<string, Style>> {
  const styles = new Map<string, Style>();
  if (part === null || !p.has(part)) return styles;
  let [id, name, level]: [string, string, number | null] = ['', '', null];
  let list: ListPlace | null = null;
  await p.xml(part, {
    open: (tag, a) => {
      if (tag === 'style') [id, name, level] = [a['styleId'] ?? '', '', null];
      else if (tag === 'numPr') list = { id: '', level: '0' };
      else if (tag === 'numId' && list !== null) list.id = a['val'] ?? '';
      else if (tag === 'ilvl' && list !== null) list.level = a['val'] ?? '0';
      else if (tag === 'name') name = a['val'] ?? '';
      else if (tag === 'outlineLvl') level = Number(a['val']) + 1;
    },
    close: (tag) => {
      if (tag !== 'style') return;
      const m = /^heading (\d)$/i.exec(name);
      const of = m !== null ? Number(m[1]) : /^title$/i.test(name) ? 1 : level;
      styles.set(id, {
        ...(of !== null && of >= 1 && of <= 9 ? { level: of } : {}),
        ...(list === null ? {} : { list }),
      });
      list = null;
    },
  });
  return styles;
}

/** Which levels of which lists give a bullet, which says nothing. All others give a number. */
async function readBullets(p: Package, part: string | null): Promise<Set<string>> {
  const formats = new Set<string>();
  const lists = new Map<string, string>();
  if (part === null || !p.has(part)) return new Set();
  let [abstract, level, list] = ['', '', ''];
  await p.xml(part, {
    open: (tag, a) => {
      if (tag === 'abstractNum') [abstract, list] = [a['abstractNumId'] ?? '', ''];
      else if (tag === 'lvl') level = a['ilvl'] ?? '';
      else if (tag === 'num') list = a['numId'] ?? '';
      else if (tag === 'abstractNumId') lists.set(list, a['val'] ?? '');
      else if (tag === 'numFmt' && list === '' && ['bullet', 'none'].includes(a['val'] ?? ''))
        formats.add(`${abstract}:${level}`);
    },
  });
  return new Set(
    [...lists].flatMap(([id, of]) =>
      [...formats].flatMap((f) => (f.startsWith(`${of}:`) ? [`${id}:${f.slice(of.length + 1)}`] : [])),
    ),
  );
}
/** Boxes of the symbol fonts that forms are made with. */
const BOXES: Record<string, Record<string, boolean | undefined> | undefined> = {
  wingdings: { fe: true, fd: true, '78': true, a8: false, '6f': false, '71': false, '72': false },
  'wingdings 2': { '52': true, '53': true, '54': true, a3: false, '2a': false },
};
const boxText = (isYes: boolean): string => `[box: ${isYes ? 'yes' : 'no'}]`;
/** Names of what stands in the text and is no text. */
const LOST: Record<string, LostKind | undefined> = {
  ...{ blip: 'picture', imagedata: 'picture', chart: 'chart', relIds: 'chart', oMath: 'equation' },
  ...{ OLEObject: 'part', altChunk: 'part' },
};

interface Paragraph {
  text: string;
  level: number | undefined;
  list: ListPlace | undefined;
}
interface Flow {
  units: Unit[];
  inserted: number;
  deleted: number;
  hidden: number;
  boxes: number;
  /** Paragraphs with a number that the app works out. */
  numbered: number;
  /** Places in tables that belong to a joined cell. */
  joined: number;
  lost: Lost;
  /** The comments by the piece where each one ends. */
  remarks: Map<string, string>;
}
type Mark = 'inserted' | 'deleted';
const MARKS: Record<string, Mark | undefined> = {
  ins: 'inserted',
  moveTo: 'inserted',
  del: 'deleted',
  moveFrom: 'deleted',
};
const AROUND: Record<Mark, [string, string]> = { inserted: ['[+', '+]'], deleted: ['[-', '-]'] };

/**
 * Reads the paragraphs and tables of one part. What is tracked as new or as taken away stays in the text, between
 * marks: nobody has decided yet which of the two holds.
 */
async function readFlow(
  p: Package,
  part: string,
  { styles, bullets }: { styles: ReadonlyMap<string, Style>; bullets: ReadonlySet<string> },
  name: string,
): Promise<Flow> {
  const flow: Flow = {
    ...{ units: [], inserted: 0, deleted: 0, hidden: 0, boxes: 0, numbered: 0, joined: 0 },
    ...{ lost: new Lost(), remarks: new Map() },
  };
  const open: Paragraph[] = [];
  /** The cells of the row that is read, for each table around this place. */
  const tables: {
    row: string[];
    cell: string[];
    number: number;
    rows: number;
    /** How many columns the cell takes, and whether it goes on with the one above or to its left. */
    span: number;
    goesOn: string;
  }[] = [];
  let [paragraphs, tableCount] = [0, 0];
  let [inText, isHidden, fallback, inProperties] = [false, false, 0, 0];
  const text = new Gathered();
  const say = (t: string): void => {
    const now = open.at(-1);
    if (now !== undefined) now.text += t;
  };
  const place = (): string =>
    tables[0] === undefined ? `${name}${paragraphs + 1}` : `t${tables[0].number}r${tables[0].rows + 1}`;
  /** A box to tick as Word makes it today: its state, until its own sign comes in the text. */
  let [box, isTicked, inBox]: [boolean | null, boolean, boolean] = [null, false, false];
  const sayBox = (isYes: boolean): void => {
    flow.boxes++;
    say(boxText(isYes));
  };
  /** A note, comment or box holds its own paragraphs; its number stands before the first of them. */
  let own = '';

  await p.xml(part, {
    open: (tag, a) => {
      if (tag === 'Fallback') fallback++;
      if (fallback > 0) return;
      switch (tag) {
        case 'p':
          open.push({ text: '', level: undefined, list: undefined });
          return;
        case 'pStyle': {
          const now = open.at(-1);
          const style = styles.get(a['val'] ?? '');
          if (now !== undefined) [now.level, now.list] = [style?.level, style?.list];
          return;
        }
        case 'numPr': {
          const now = open.at(-1);
          if (now !== undefined) now.list = { id: now.list?.id ?? '', level: now.list?.level ?? '0' };
          return;
        }
        case 'numId':
        case 'ilvl': {
          const list = open.at(-1)?.list;
          if (list !== undefined) list[tag === 'numId' ? 'id' : 'level'] = a['val'] ?? '0';
          return;
        }
        case 'gridBefore':
          // Unlike a span, nothing before the row is a width too.
          if (a['val'] !== '0') tables.at(-1)?.row.push(...Array<string>(spanOf(a['val'])).fill(''));
          return;
        case 'gridSpan': {
          const table = tables.at(-1);
          if (table !== undefined) table.span = spanOf(a['val']);
          return;
        }
        case 'vMerge':
        case 'hMerge': {
          const table = tables.at(-1);
          if (table !== undefined && a['val'] !== 'restart') table.goesOn = tag === 'vMerge' ? ABOVE : LEFT;
          return;
        }
        case 'checkbox':
          [box, isTicked] = [false, false];
          return;
        case 'checkBox':
          [inBox, isTicked] = [true, false];
          return;
        case 'default':
        case 'checked':
          // The state stands after the one that the box had at first.
          if (inBox) isTicked = !isOff(a['val']);
          else if (box !== null) box = !isOff(a['val']);
          return;
        case 'sym': {
          const of = BOXES[(a['font'] ?? '').toLowerCase()]?.[(a['char'] ?? '').slice(-2).toLowerCase()];
          if (box !== null) return;
          if (of !== undefined) sayBox(of);
          else flow.lost.add('sign');
          return;
        }
        case 'outlineLvl': {
          const [now, level] = [open.at(-1), Number(a['val']) + 1];
          if (now !== undefined && level >= 1 && level <= 9) now.level = level;
          return;
        }
        case 'pPr':
        case 'trPr':
        case 'rPr':
          inProperties++;
          if (tag === 'rPr') isHidden = false;
          return;
        case 'vanish':
          isHidden = !isOff(a['val']);
          return;
        case 't':
        case 'delText':
          inText = true;
          return;
        case 'tab':
          if (inProperties === 0) say('\t');
          return;
        case 'br':
        case 'cr':
          say('\n');
          return;
        case 'noBreakHyphen':
          say('-');
          return;
        case 'footnoteReference':
        case 'endnoteReference':
          say(`[${tag === 'footnoteReference' ? 'fn' : 'en'}${a['id'] ?? ''}]`);
          return;
        case 'footnote':
        case 'endnote':
          own =
            a['type'] === undefined || a['type'] === 'normal'
              ? `${tag === 'footnote' ? 'fn' : 'en'}${a['id'] ?? ''}`
              : '-';
          return;
        case 'commentReference':
          flow.remarks.set(a['id'] ?? '', place());
          return;
        case 'tbl':
          tables.push({ row: [], cell: [], number: ++tableCount, rows: 0, span: 1, goesOn: '' });
          return;
        case 'r':
          isHidden = false;
          return;
        default: {
          const lost = LOST[tag];
          if (lost !== undefined) flow.lost.add(lost);
          const kind = MARKS[tag];
          // The same name inside the properties says only that the end of the paragraph is new.
          if (kind !== undefined && inProperties === 0) {
            flow[kind]++;
            say(AROUND[kind][0]);
          }
        }
      }
    },
    text: (t) => {
      if (inText && fallback === 0) text.add(t);
    },
    close: (tag) => {
      if (tag === 'Fallback') fallback--;
      if (fallback > 0) return;
      switch (tag) {
        case 't':
        case 'delText': {
          const t = text.take();
          inText = false;
          if (box !== null) return;
          if (isHidden && t.trim() !== '') flow.hidden++;
          say(isHidden && t.trim() !== '' ? `[hidden: ${t}]` : t);
          return;
        }
        case 'checkBox':
          inBox = false;
          sayBox(isTicked);
          return;
        case 'r':
        case 'sdt':
          // Its own sign is the text of the box, which stands in a run of it.
          if (box !== null && (tag === 'sdt' || inProperties === 0)) {
            sayBox(box);
            box = null;
          }
          return;
        case 'pPr':
        case 'trPr':
        case 'rPr':
          inProperties--;
          return;
        case 'p': {
          const done = open.pop();
          if (done === undefined) return;
          const said = done.text.trim();
          const { list } = done;
          if (
            said !== '' &&
            list !== undefined &&
            list.id !== '0' &&
            !bullets.has(`${list.id}:${list.level}`)
          )
            flow.numbered++;
          const table = tables.at(-1);
          if (table !== undefined) {
            if (said !== '') table.cell.push(said.replaceAll('\n', ' '));
          } else if (said !== '' && own !== '-') {
            paragraphs++;
            const at = own !== '' ? own : `${name}${paragraphs}`;
            flow.units.push({ at, text: said, ...(done.level === undefined ? {} : { level: done.level }) });
          }
          return;
        }
        case 'tc': {
          const table = tables.at(-1);
          if (table === undefined) return;
          const { cell, span, goesOn } = table;
          const own = goesOn !== '' && cell.length === 0;
          table.row.push(...(own ? Array<string>(span).fill(goesOn) : spread(cell.join(' '), span)));
          flow.joined += own ? span : span - 1;
          [table.cell, table.span, table.goesOn] = [[], 1, ''];
          return;
        }
        case 'tr': {
          const table = tables.at(-1);
          if (table === undefined) return;
          table.rows++;
          const [row, outer] = [table.row.join(' | '), tables.at(-2)];
          table.row = [];
          if (outer !== undefined) outer.cell.push(row);
          else if (row.replaceAll(/[| ←↑]/g, '') !== '')
            flow.units.push({ at: `t${table.number}r${table.rows}`, text: `| ${row} |` });
          return;
        }
        case 'tbl':
          tables.pop();
          return;
        case 'footnote':
        case 'endnote':
          own = '';
          return;
        default: {
          const kind = MARKS[tag];
          if (kind !== undefined && inProperties === 0) say(AROUND[kind][1]);
        }
      }
    },
  });
  return flow;
}

async function readComments(
  p: Package,
  part: string | null,
  places: ReadonlyMap<string, string>,
): Promise<Remark[]> {
  const all: Remark[] = [];
  if (part === null || !p.has(part)) return all;
  let [now, inText]: [Remark | null, boolean] = [null, false];
  const text = new Gathered();
  await p.xml(part, {
    open: (tag, a) => {
      if (tag === 'comment')
        all.push((now = { at: places.get(a['id'] ?? '') ?? '?', by: a['author'] ?? '', text: '' }));
      else if (tag === 't') inText = true;
    },
    text: (t) => {
      if (inText) text.add(t);
    },
    close: (tag) => {
      if (now === null) return;
      if (tag === 't') {
        now.text += text.take();
        inText = false;
      } else if (tag === 'p') now.text = `${now.text.trim()} `;
      else if (tag === 'comment') {
        now.text = now.text.trim();
        now = null;
      }
    },
  });
  return all;
}

export async function openWord(p: Package, main: string): Promise<Doc> {
  const known = {
    styles: await readStyles(p, p.related(main, 'styles')),
    bullets: await readBullets(p, p.related(main, 'numbering')),
  };
  const body = await readFlow(p, main, known, 'p');
  const [units, others]: [Unit[], Flow[]] = [[...body.units], []];
  const parts = p.relations(main).filter((r) => r.part !== null && p.has(r.part));
  for (const [type, name] of [
    ['footnotes', 'fn'],
    ['endnotes', 'en'],
    ['header', 'header'],
    ['footer', 'footer'],
  ] as const)
    for (const [i, r] of parts.filter((x) => x.type === type).entries()) {
      const flow = await readFlow(p, r.part ?? '', known, name);
      const isEdge = type === 'header' || type === 'footer';
      units.push(...flow.units.map((u) => ({ at: isEdge ? `${name}${i + 1}` : u.at, text: u.text })));
      others.push(flow);
    }
  const lost = new Lost();
  for (const f of [body, ...others]) lost.addAll(f.lost);
  const count = (of: 'inserted' | 'deleted' | 'hidden' | 'boxes' | 'numbered' | 'joined'): number =>
    [body, ...others].reduce((n, f) => n + f[of], 0);
  const [inserted, deleted, hidden] = [count('inserted'), count('deleted'), count('hidden')];
  const [boxes, numbered, joined] = [count('boxes'), count('numbered'), count('joined')];
  if (body.units.length === 0 && !p.has(main)) throw broken('it has no text part');
  return {
    ...{ kind: 'docx', count: units.length, numbered: null },
    unit: (i) => Promise.resolve(units[i] ?? { at: '', text: '' }),
    outline: () => Promise.resolve(units.filter((u) => u.level !== undefined)),
    comments: await readComments(p, p.related(main, 'comments'), body.remarks),
    doubts: [
      ...lost.lines,
      ...(numbered > 0
        ? [
            `${plural(numbered, 'paragraph has', 'paragraphs have')} a number that the app works out and that is not in this text, so nothing is found by a number such as 7.3.`,
          ]
        : []),
    ],
    notes: [
      ...(joined > 0 ? [joinedNote(joined)] : []),
      ...(boxes > 0
        ? [`${plural(boxes, 'box', 'boxes')} to tick: [box: yes] is ticked, [box: no] is not.`]
        : []),
      ...(inserted + deleted > 0
        ? [
            `The file has tracked changes that nobody has accepted: ${inserted} inserted, as [+new+], and ${deleted} deleted, as [-old-].`,
          ]
        : []),
      ...(hidden > 0 ? [`${hidden} texts are hidden in the app; they stand as [hidden: …].`] : []),
    ],
  };
}
