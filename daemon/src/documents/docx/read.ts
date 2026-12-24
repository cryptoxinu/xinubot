import { broken } from '../limits.ts';
import type { Package } from '../package.ts';
import type { Doc, Remark, Unit } from '../text.ts';
import { Gathered } from '../xml.ts';

const isOff = (v: string | undefined): boolean => v === '0' || v === 'false' || v === 'off';

/** The level of each style that is a heading, by the name that Word gives it in every language. */
async function headingStyles(p: Package, part: string | null): Promise<Map<string, number>> {
  const levels = new Map<string, number>();
  if (part === null || !p.has(part)) return levels;
  let [id, name, level]: [string, string, number | null] = ['', '', null];
  await p.xml(part, {
    open: (tag, a) => {
      if (tag === 'style') [id, name, level] = [a['styleId'] ?? '', '', null];
      else if (tag === 'name') name = a['val'] ?? '';
      else if (tag === 'outlineLvl') level = Number(a['val']) + 1;
    },
    close: (tag) => {
      if (tag !== 'style') return;
      const m = /^heading (\d)$/i.exec(name);
      const of = m !== null ? Number(m[1]) : /^title$/i.test(name) ? 1 : level;
      if (of !== null && of >= 1 && of <= 9) levels.set(id, of);
    },
  });
  return levels;
}

interface Paragraph {
  text: string;
  level: number | undefined;
}
interface Flow {
  units: Unit[];
  inserted: number;
  deleted: number;
  hidden: number;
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
  styles: ReadonlyMap<string, number>,
  name: string,
): Promise<Flow> {
  const flow: Flow = { units: [], inserted: 0, deleted: 0, hidden: 0, remarks: new Map() };
  const open: Paragraph[] = [];
  /** The cells of the row that is read, for each table around this place. */
  const tables: { row: string[]; cell: string[]; number: number; rows: number }[] = [];
  let [paragraphs, tableCount] = [0, 0];
  let [inText, isHidden, fallback, inProperties] = [false, false, 0, 0];
  const text = new Gathered();
  const say = (t: string): void => {
    const now = open.at(-1);
    if (now !== undefined) now.text += t;
  };
  const place = (): string =>
    tables[0] === undefined ? `${name}${paragraphs + 1}` : `t${tables[0].number}r${tables[0].rows + 1}`;
  /** A note, comment or box holds its own paragraphs; its number stands before the first of them. */
  let own = '';

  await p.xml(part, {
    open: (tag, a) => {
      if (tag === 'Fallback') fallback++;
      if (fallback > 0) return;
      switch (tag) {
        case 'p':
          open.push({ text: '', level: undefined });
          return;
        case 'pStyle': {
          const now = open.at(-1);
          if (now !== undefined) now.level = styles.get(a['val'] ?? '');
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
          tables.push({ row: [], cell: [], number: ++tableCount, rows: 0 });
          return;
        case 'r':
          isHidden = false;
          return;
        default: {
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
          if (isHidden && t.trim() !== '') flow.hidden++;
          say(isHidden && t.trim() !== '' ? `[hidden: ${t}]` : t);
          return;
        }
        case 'pPr':
        case 'trPr':
        case 'rPr':
          inProperties--;
          return;
        case 'p': {
          const done = open.pop();
          if (done === undefined) return;
          const said = done.text.trim();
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
          table?.row.push(table.cell.join(' '));
          if (table !== undefined) table.cell = [];
          return;
        }
        case 'tr': {
          const table = tables.at(-1);
          if (table === undefined) return;
          table.rows++;
          const [row, outer] = [table.row.join(' | '), tables.at(-2)];
          table.row = [];
          if (outer !== undefined) outer.cell.push(row);
          else if (row.replaceAll(/[| ]/g, '') !== '')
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
  const styles = await headingStyles(p, p.related(main, 'styles'));
  const body = await readFlow(p, main, styles, 'p');
  const [units, others]: [Unit[], Flow[]] = [[...body.units], []];
  const parts = p.relations(main).filter((r) => r.part !== null && p.has(r.part));
  for (const [type, name] of [
    ['footnotes', 'fn'],
    ['endnotes', 'en'],
    ['header', 'header'],
    ['footer', 'footer'],
  ] as const)
    for (const [i, r] of parts.filter((x) => x.type === type).entries()) {
      const flow = await readFlow(p, r.part ?? '', styles, name);
      const isEdge = type === 'header' || type === 'footer';
      units.push(...flow.units.map((u) => ({ at: isEdge ? `${name}${i + 1}` : u.at, text: u.text })));
      others.push(flow);
    }
  const count = (of: 'inserted' | 'deleted' | 'hidden'): number =>
    [body, ...others].reduce((n, f) => n + f[of], 0);
  const [inserted, deleted, hidden] = [count('inserted'), count('deleted'), count('hidden')];
  if (body.units.length === 0 && !p.has(main)) throw broken('it has no text part');
  return {
    ...{ kind: 'docx', count: units.length, numbered: null },
    unit: (i) => Promise.resolve(units[i] ?? { at: '', text: '' }),
    outline: () => Promise.resolve(units.filter((u) => u.level !== undefined)),
    comments: await readComments(p, p.related(main, 'comments'), body.remarks),
    notes: [
      ...(inserted + deleted > 0
        ? [
            `The file has tracked changes that nobody has accepted: ${inserted} inserted, as [+new+], and ${deleted} deleted, as [-old-].`,
          ]
        : []),
      ...(hidden > 0 ? [`${hidden} texts are hidden in the app; they stand as [hidden: …].`] : []),
    ],
  };
}
