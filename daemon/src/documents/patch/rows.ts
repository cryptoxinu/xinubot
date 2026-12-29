import { type RowsPlan, isBetween, reachAfter, rowAfter } from '../append.ts';
import { mayName } from '../edits.ts';
import type { Format } from '../formats.ts';
import { LIMITS, needsApp, tooLarge } from '../limits.ts';
import { letterOf } from '../refs.ts';
import type { OwnersWord } from '../signed.ts';
import { Unsigned } from '../unsign/unsign.ts';
import { BY_PLACE } from '../xlsx/formula.ts';
import { Around, tagsIn, torn, valueIn } from './around.ts';
import { type RowsMoved, drawAnew } from './drawn.ts';
import { Follow, filled } from './follow.ts';
import { type Area, type Formula, areaOf, dependants, meets, placed } from './references.ts';
import { type Scanned, cellKey, scan } from './scan.ts';
import { formatsIn, is1904 } from './styles.ts';
import {
  type Main,
  type Patched,
  type Put,
  type SpanKind,
  clear,
  contentOf,
  flag,
  isProtected,
  readMain,
  styleAt,
} from './workbook.ts';
import {
  type ChangedSpan,
  Parts,
  type Span,
  attribute,
  bytesOf,
  escaped,
  replaceParts,
  writeSpans,
} from './zip.ts';

const MOST_NAMED = 5;
/** Some places by their names, and how many more there are. */
const named = (all: readonly string[]): string =>
  `${all.slice(0, MOST_NAMED).join(', ')}${all.length > MOST_NAMED ? ` and ${all.length - MOST_NAMED} more` : ''}`;

/** A workbook with the place of the new rows in it. */
interface Work {
  parts: Parts;
  main: Main;
  plan: RowsPlan;
  index: number;
  sheets: (Scanned | undefined)[];
  ours: Scanned;
  follow: Follow;
  put: Put;
}
const nameOf = ({ main }: Pick<Work, 'main'>, f: Pick<Formula, 'sheet' | 'row' | 'column'>): string =>
  `${main.sheets[f.sheet]?.name ?? ''}!${letterOf(f.column)}${f.row}`;

/**
 * Adds rows to a table, behind its last one or between two others (rule 15a). Their formulas and formats are those of the
 * row above. Where there is no room, what stands below goes down with everything that speaks of it. What cannot be
 * followed is refused before anything is written.
 */
export function patchRows(
  bytes: Buffer,
  plan: RowsPlan,
  o: { formulasAsText: boolean; onSigned?: OwnersWord; signs?: true },
): Patched {
  const parts = new Parts(bytes);
  const unsigned = new Unsigned(parts, o.onSigned, o.signs);
  if (unsigned.isInSheets)
    throw needsApp(
      'a signature or its day stands in the cells or is drawn over them, and new rows would move its place. First set a cell with `signed`, and then add the rows to that copy',
    );
  const main = readMain(parts);
  const index = main.known.sheets.indexOf(plan.sheet.toLowerCase());
  const sheets = main.sheets.map(({ name, link }, i) => {
    if (link?.type !== 'worksheet') return undefined;
    const wanted = { has: (row: number) => i === index && row >= plan.last };
    return scan(
      { index: i, name, part: link.part, text: parts.text(link.part) },
      main.known,
      wanted,
      main.waysOut,
    );
  });
  const ours = sheets[index];
  if (ours === undefined) throw needsApp(`"${plan.sheet}" is no sheet of cells`);
  const spans = new Map<string, Span<SpanKind>[]>();
  const put: Put = (part, span) => {
    const list = spans.get(part);
    if (list === undefined) spans.set(part, [span]);
    else list.push(span);
  };
  const follow = new Follow(plan, index, main.known);
  const w: Work = { parts, main, plan, index, sheets, ours, follow, put };
  checkRoom(w);

  const { grown, short, unknown } = moveFormulas(w);
  const from1904 = is1904(main.text);
  const carried = newRows(w, {
    formats: formatsIn(parts, main.part),
    from1904,
    formulasAsText: o.formulasAsText,
  });
  if (plan.isMoved) renumber(ours, plan.last, (row) => rowAfter(plan, row), put);
  const around = new Around(w);
  for (const sheet of sheets) if (sheet !== undefined) around.sheet(sheet);
  around.names();
  around.tables();
  around.drawings();
  around.chain(carried);

  const area = areaOfNew(w);
  const formulas = sheets.flatMap((s) => s?.formulas ?? []);
  // Rows between two others are read by those alone that have grown.
  const fresh = isBetween(plan) ? [] : [area];
  const seeds = [...fresh, ...grown.map((f) => f.out)];
  const found = dependants(formulas, seeds);
  if (found === null)
    throw tooLarge('too many formulas hang on each other in this workbook to be followed here');
  for (const f of grown) found.add(f);
  const calc = new RegExp(`<${main.prefix}calcPr(?=[\\s/>])([^>]*?)(/?)>`).exec(main.text);
  if (found.size + carried.length > 0 && attribute(calc?.[1] ?? '', 'calcMode') === 'manual')
    throw needsApp(
      'the workbook calculates only by hand, and formulas hang on the new rows: nobody would see that their results are missing',
    );
  const derived: Patched['derived'] = [];
  for (const sheet of sheets) {
    if (sheet === undefined) continue;
    const areas = [...found].filter((f) => f.sheet === sheet.index).map((f) => f.out);
    if (areas.length > 0) clear(sheet, areas, put, derived);
  }
  const drawn = drawAnew(
    w,
    movedIn(
      w,
      fresh,
      [...found].map((f) => f.out),
    ),
  );
  const { notUpdated } = drawn;
  if (found.size + carried.length > 0 || notUpdated.length > 0)
    flag(main, calc, (span) => put(main.part, span));

  const manifest: ChangedSpan<SpanKind>[] = [];
  const next = new Map<string, Buffer>();
  for (const part of new Set([...spans.keys(), ...unsigned.touched])) {
    const text =
      part === main.part ? main.text : (sheets.find((s) => s?.part === part)?.text ?? parts.text(part));
    const made = writeSpans(part, text, unsigned.spans(part, spans.get(part) ?? []));
    manifest.push(...made.manifest);
    next.set(part, made.bytes);
  }
  const made = replaceParts(parts.zip, next, unsigned.parts);
  const { notes, takenOut, isUnsure } = unsigned.done(
    made,
    plan.cells.some((c) => mayName(c.value)),
  );
  return {
    ...{ bytes: made, manifest, emptied: [], takenOut, isUnsure, notUpdated },
    derived: derived.map((d) => ({ ...d, ref: lowered(w, d) })),
    sends: [...found]
      .sort((a, b) => a.sheet - b.sheet || a.row - b.row || a.column - b.column)
      .flatMap((f) => f.waysOut.map((way) => `${nameOf(w, f)} (${way})`))
      .concat(
        carried.flatMap((c) => c.waysOut.map((way) => `${nameOf(w, { sheet: index, ...c })} (${way})`)),
      ),
    notes: [...notes, ...drawn.notes, ...notesOf(w, { short, unknown, rules: around.short })],
    asText: plan.cells.flatMap((c) =>
      typeof c.value === 'string' && c.value.startsWith('=')
        ? [`${plan.sheet}!${letterOf(c.column)}${c.row}`]
        : [],
    ),
  };
}

/** Where the new rows change what a formula reads, in the rows of the old file. */
function areaOfNew({ plan, index }: Work): Area {
  const { last, count, left, right, isMoved } = plan;
  return { sheet: index, top: last + 1, bottom: isMoved ? last + 1 : last + count, left, right };
}
const lowered = ({ plan, ours }: Work, { sheet, ref }: { sheet: string; ref: string }): string => {
  if (sheet !== ours.name) return ref;
  const at = areaOf(0, ref);
  return at === null ? ref : `${letterOf(at.left)}${rowAfter(plan, at.top)}`;
};

/** Refuses what no code can add rows to without a loss (rule 15). */
function checkRoom(w: Work): void {
  const { parts, main, plan, index, ours } = w;
  const { last, left, right, count, isMoved } = plan;
  const { text, prefix: p, name } = ours;
  if (isProtected(ours)) throw needsApp(`the sheet "${name}" is protected`);
  if (isMoved && ours.used.bottom + count > LIMITS.rows)
    throw needsApp('the sheet has no room for more rows');
  const line: Area = { sheet: index, top: last, bottom: last, left, right };
  const isAcross = (a: Area): boolean => a.sheet === index && isMoved && a.top <= last && a.bottom > last;
  const fresh: Area = { ...line, top: last + 1, bottom: last + count };
  for (const a of ours.arrays)
    if (meets(a, line) || isAcross(a) || (!isMoved && meets(a, fresh)))
      throw needsApp(`a formula that fills several cells stands at the end of the table on "${name}"`);
  for (const tag of tagsIn(text, 'mergeCell')) {
    const range = valueIn(tag, 'ref')?.text ?? '';
    const m = areaOf(index, range);
    if (m !== null && (meets(m, line) || isAcross(m) || (!isMoved && meets(m, fresh))))
      throw needsApp(`the merged cells ${range} stand where the new rows go`);
  }
  for (const [key, cell] of ours.cells)
    if (key.startsWith(`${last},`) && /\s(?:vm|cm)\s*=/.test(cell.attributes))
      throw needsApp('the row above the new ones holds more than values, such as a picture or a data type');
  const links = parts.links(main.sheets[index]?.link?.part ?? '');
  for (const { type, part } of links) {
    if (type === 'pivotTable') {
      const [place] = tagsIn(parts.text(part), 'location');
      const at = areaOf(index, attribute(place?.attributes ?? '', 'ref') ?? '');
      if (at !== null && (isMoved ? at.bottom > last : meets(at, fresh)))
        throw needsApp(isMoved ? torn(plan, 'a pivot table') : 'a pivot table stands where the new rows go');
    } else if (type === 'table' && !isMoved) {
      const [head] = tagsIn(parts.text(part), 'table');
      const at = areaOf(index, attribute(head?.attributes ?? '', 'ref') ?? '');
      if (at !== null && !meets(at, line) && meets(at, fresh))
        throw needsApp('another table stands where the new rows go');
    } else if (isMoved && /^(?:comments|threadedComment)$/.test(type)) {
      const isBelow = [...tagsIn(parts.text(part), 'comment|threadedComment')].some(
        (c) => (areaOf(index, attribute(c.attributes, 'ref') ?? '')?.top ?? Infinity) > last,
      );
      if (isBelow) throw needsApp(`${torn(plan, 'the comments below it')}. Add the rows in the app`);
    }
  }
  if (!isMoved) return;
  const fixed = /<(?:[\w.-]+:)?(controls|oleObjects|scenarios|customSheetViews)[\s>]/.exec(text);
  if (fixed !== null) throw needsApp(torn(plan, `something on "${name}" (${fixed[1]})`));
  for (const tag of tagsIn(text, 'brk', text.indexOf(`</${p}sheetData>`)))
    if (Number(attribute(tag.attributes, 'id')) >= last && isRowBreak(text, tag.from))
      throw needsApp(torn(plan, 'the pages of the sheet'));
}
/** What the new rows do to the cells of charts and pivot tables. `fresh`: their place. `open`: formulas whose result went. */
function movedIn({ plan, index, follow }: Work, fresh: readonly Area[], open: readonly Area[]): RowsMoved {
  const { last, left, right, carried } = plan;
  const isOurs = (a: Area): boolean => a.sheet === index && a.left <= right && a.right >= left;
  const rows = (a: Area): [number, number] =>
    a.sheet === index ? reachAfter(plan, { ...a, isRange: true, isFixed: true }, null) : [a.top, a.bottom];
  const isAcross = (a: Area): boolean => isBetween(plan) && isOurs(a) && a.top <= last && a.bottom > last;
  const grows = (a: Area): boolean =>
    isAcross(a) || (a.sheet === index && rows(a)[1] !== rowAfter(plan, a.bottom));
  return {
    text: (f, sheet, what) => follow.cell(f, { sheet, row: 0, column: 0 }, what),
    rows,
    isTorn: (a) => (a === null ? plan.isMoved : a.sheet === index && rowAfter(plan, a.bottom) !== a.bottom),
    isShuffled: isAcross,
    isRecounted: (a) => grows(a) || fresh.some((x) => meets(a, x)),
    isShort: (a) => !isBetween(plan) && isOurs(a) && a.bottom === last && a.top < last && !grows(a),
    isOpen: (a) =>
      open.some((x) => meets(a, x)) || (grows(a) && carried.some((c) => c >= a.left && c <= a.right)),
    torn: (what) => torn(plan, what),
  };
}
const isRowBreak = (text: string, at: number): boolean =>
  text.lastIndexOf('rowBreaks', at) > text.lastIndexOf('colBreaks', at);

interface Moved {
  /** Formulas that read other cells than before: their stored values are old. */
  grown: Formula[];
  /** Formulas that read the last row and not the new ones. */
  short: string[];
  /** Formulas that name their cells by a text or by a count. */
  unknown: string[];
}
/** Writes every formula anew that the new rows change, and gives a formula of its own to each cell of a shared one. */
function moveFormulas(w: Work): Moved {
  const { plan, index, sheets, follow, put } = w;
  const { first, end, last, left, right, isMoved } = plan;
  const out: Moved = { grown: [], short: [], unknown: [] };
  for (const sheet of sheets) {
    if (sheet === undefined) continue;
    const groups = new Map<
      string,
      { f: Formula; tag: string; own: string; next: string; isOwn: boolean }[]
    >();
    for (const f of sheet.formulas) {
      const what = nameOf(w, f);
      const own = follow.own(f);
      const isParted = follow.isParted(own, f);
      const next = isParted ? apart(w, f, own, what) : follow.cell(own, f, what);
      const goesDown = f.sheet === index && isMoved && f.row > last;
      const tag = sheet.text.slice(f.at.from, f.at.body);
      const item = { f, tag, own, next, isOwn: next !== own || goesDown };
      const isInside =
        f.sheet === index && f.row >= first && f.row <= end && f.column >= left && f.column <= right;
      if (isParted || reads(w, f, own, next) || ((goesDown || next !== own) && BY_PLACE.test(own)))
        out.grown.push(f);
      if (!isInside && !isBetween(plan) && follow.readsOnlyLast(own, f)) out.short.push(what);
      if (/\b(?:INDIRECT|OFFSET|ADDRESS)\s*\(/i.test(own)) out.unknown.push(what);
      if (f.isShared) {
        const id = attribute(tag, 'si') ?? '';
        const group = groups.get(id);
        if (group === undefined) groups.set(id, [item]);
        else group.push(item);
      } else if (next !== own)
        put(sheet.part, { from: f.at.body, to: f.at.end, text: textOf(next), kind: 'formula' });
      const isArray =
        f.out.top !== f.out.bottom || f.out.left !== f.out.right || attribute(tag, 't') === 'array';
      const ref =
        isArray && goesDown
          ? valueIn({ from: f.at.from, head: f.at.body, attributes: tag.slice(tag.search(/\s/), -1) }, 'ref')
          : null;
      if (ref !== null)
        put(sheet.part, {
          ...{ from: ref.from, to: ref.to, kind: 'range' },
          text: ref.text.replaceAll(/\d+/g, (row) => String(rowAfter(plan, Number(row)))),
        });
    }
    for (const group of groups.values()) {
      if (!group.some((x) => x.isOwn)) continue;
      const p = sheet.prefix;
      for (const { f, tag, next } of group) {
        const rest = tag
          .replace(/^<[^\s/>]+/, '')
          .replace(/\/?>$/, '')
          .replaceAll(/\s+(?:t|ref|si)\s*=\s*(?:"[^"]*"|'[^']*')/g, '')
          .trimEnd();
        put(sheet.part, {
          ...{ from: f.at.from, to: f.at.to, kind: 'formula' },
          text: `<${p}f${rest}>${textOf(next)}</${p}f>`,
        });
      }
    }
  }
  return out;
}
const textOf = (formula: string): string => bytesOf(escaped(formula));
/**
 * The formula of a cell of which the new rows part a cell that it reads. Only a formula that is the one of the row above
 * the new ones, filled down or up, surely means the cell so many rows away: the new rows have that formula as well.
 */
function apart({ plan, index, ours, main, follow }: Work, f: Formula, own: string, what: string): string {
  const model = ours.formulas.find((x) => x.row === plan.last && x.column === f.column);
  const like = model === undefined ? '' : filled(follow.own(model), index, main.known, f.row - plan.last, 0);
  if (like !== own)
    throw needsApp(
      `the new rows would stand between ${what} and a row that its formula reads, and nobody can say whether it should read them instead`,
    );
  return follow.apart(own, f, what);
}
/** Whether a formula reads the new rows by its own text, or by a name or a table that has grown. */
function reads({ plan, index }: Work, f: Formula, own: string, next: string): boolean {
  const { first, last, left, right } = plan;
  if (isBetween(plan))
    return (f.reads ?? []).some((r) => {
      const area = r.sheet === index && r.ownRow !== true ? placed(f, r) : null;
      return (
        area !== null && area.top <= last && area.bottom > last && area.left <= right && area.right >= left
      );
    });
  const isLonger =
    next !== own &&
    // One that only goes down with its cells reads the same ones.
    (f.reads ?? []).some((r) => r.sheet === index && placedBottom(f, r) === last);
  if (isLonger) return true;
  return (f.reads ?? []).some(
    (r) =>
      r.sheet === index &&
      r.ownRow !== true &&
      !r.moves.includes(true) &&
      r.top <= last &&
      r.bottom === last &&
      // One cell is no list that has grown, but for a table of one row.
      (r.top < last || first === last) &&
      r.left <= right &&
      r.right >= left,
  );
}
const placedBottom = (f: Formula, r: { bottom: number; moves: readonly boolean[] }): number =>
  r.bottom + (r.moves[2] === true ? f.down : 0);

/** The new rows. Gives the cells among them that have a formula. */
function newRows(
  w: Work,
  o: { formats: (style: string | undefined) => Format; from1904: boolean; formulasAsText: boolean },
): { row: number; column: number; waysOut: readonly string[] }[] {
  const { plan, ours, main, index, follow, put } = w;
  const { last, left, right, count, isMoved } = plan;
  const { prefix: p, text } = ours;
  const line = ours.rows.get(last);
  if (line === undefined) throw needsApp(`the file holds no row ${last} on "${ours.name}"`);
  const added: { row: number; column: number; waysOut: readonly string[] }[] = [];
  const given = new Map(plan.cells.map((c) => [cellKey(c.row, c.column), c.value]));
  const models = Array.from({ length: right - left + 1 }, (_, i) => {
    const column = left + i;
    const cell = ours.cells.get(cellKey(last, column));
    const style = cell === undefined ? styleAt(ours, line, column) : attribute(cell.attributes, 's');
    const f = plan.carried.includes(column)
      ? ours.formulas.find((x) => x.row === last && x.column === column)
      : undefined;
    if (plan.carried.includes(column) && f === undefined)
      throw needsApp('the row above the new ones has a formula that is not its own');
    const what = `${ours.name}!${letterOf(column)}${last}`;
    const own = f === undefined ? '' : follow.own(f);
    const isParted = f !== undefined && follow.isParted(own, f);
    const next = f === undefined ? '' : isParted ? follow.apart(own, f, what) : follow.cell(own, f, what);
    return { column, style, f, own: next };
  });
  const cellsOf = (row: number): Map<number, string> => {
    const cells = new Map<number, string>();
    for (const { column, style, f, own } of models) {
      const start = `<${p}c r="${letterOf(column)}${row}"${style === undefined ? '' : ` s="${style}"`}`;
      if (f !== undefined) {
        added.push({ row, column, waysOut: f.waysOut });
        cells.set(
          column,
          `${start}><${p}f>${textOf(filled(own, index, main.known, row - last, 0))}</${p}f></${p}c>`,
        );
        continue;
      }
      const ref = `${ours.name}!${letterOf(column)}${row}`;
      const value = given.get(cellKey(row, column)) ?? null;
      const { type, body } = contentOf(value, { ...o, ref, prefix: p, format: o.formats(style) });
      if (body !== '') cells.set(column, `${start}${type}>${bytesOf(body)}</${p}c>`);
      else if (style !== undefined) cells.set(column, `${start}/>`);
    }
    return cells;
  };
  const rowTag = (attributes: string, row: number): string => {
    const rest = attributes
      .replace(/\/$/, '')
      .replaceAll(/\s+(?:r|spans|hidden|collapsed)\s*=\s*(?:"[^"]*"|'[^']*')/g, '')
      .trimEnd();
    return `<${p}row r="${row}"${rest}>`;
  };
  const close = `</${p}row>`;
  // Rows that go in at one place are one piece.
  const pieces: { from: number; to: number; text: string }[] = [];
  const next = [...ours.rows].concat([...ours.bare].map(([row, r]) => [row, { ...r, cells: [], end: 0 }]));
  const under = next.filter(([row]) => row > last).sort((a, b) => a[0] - b[0]);
  const end = text.indexOf(`</${p}sheetData>`);
  for (let k = 1; k <= count; k++) {
    const row = last + k;
    const cells = cellsOf(row);
    const old = isMoved ? undefined : under.find(([r]) => r === row)?.[1];
    if (old === undefined) {
      const from = isMoved ? line.end + close.length : (under.find(([r]) => r > row)?.[1].from ?? end);
      const made = `${rowTag(line.attributes, row)}${[...cells.values()].join('')}${close}`;
      const piece = pieces.at(-1);
      if (piece?.from === from) piece.text += made;
      else pieces.push({ from, to: from, text: made });
      continue;
    }
    // An empty row that has a format already: what stands beside the table in it stays.
    for (const c of old.cells) {
      const at = ours.cells.get(cellKey(row, c.column));
      if (at !== undefined && !cells.has(c.column))
        cells.set(c.column, withPlace(text.slice(at.from, at.to), p, c.column, row));
    }
    const all = [...cells].sort((a, b) => a[0] - b[0]).map(([, cell]) => cell);
    const hidden = attribute(old.attributes, 'hidden');
    if (hidden === '1' || hidden === 'true')
      throw needsApp('the rows under the table are hidden, and new ones would be as well');
    put(ours.part, {
      ...{ from: old.from, to: old.end === 0 ? old.head : old.end + close.length, kind: 'row' },
      text: `${rowTag(old.attributes, row)}${all.join('')}${close}`,
    });
  }
  for (const piece of pieces) put(ours.part, { ...piece, kind: 'row' });
  return added;
}
/** A cell without a place of its own is given one, as cells may come to stand before it. */
const withPlace = (cell: string, p: string, column: number, row: number): string =>
  /^<[^>]*?\sr\s*=/.test(cell) ? cell : cell.replace(`<${p}c`, `<${p}c r="${letterOf(column)}${row}"`);

/** Every row below this one, and each cell in it, has its new number. */
export function renumber(ours: Scanned, last: number, after: (row: number) => number, put: Put): void {
  const number = (from: number, head: number, row: number): void => {
    const tag = ours.text.slice(from, head);
    const attributes = tag.slice(tag.search(/[\s/>]/), -1);
    const value = valueIn({ from, head, attributes }, 'r');
    if (value === null) return;
    const digits = String(row).length;
    put(ours.part, { from: value.to - digits, to: value.to, text: String(after(row)), kind: 'place' });
  };
  for (const list of [ours.rows, ours.bare])
    for (const [row, r] of list) if (row > last) number(r.from, r.head, row);
  for (const [key, c] of ours.cells) {
    const row = Number(key.slice(0, key.indexOf(',')));
    if (row > last) number(c.from, c.head, row);
  }
}

/** What the new rows do not reach, for whoever has to look at it. */
function notesOf(
  w: Work,
  { short, unknown, rules }: Pick<Moved, 'short' | 'unknown'> & { rules: readonly string[] },
): string[] {
  const { parts, plan, ours } = w;
  const out: string[] = [];
  if (short.length > 0)
    out.push(
      `these formulas read the old last row and not the new ones, so look whether they should: ${named(short)}`,
    );
  if (plan.isMoved && unknown.length > 0)
    out.push(
      `rows went down, and these formulas say their cells by a text or a count, so look at them: ${named(unknown)}`,
    );
  if (rules.length > 0) out.push(`${named([...new Set(rules)])} does not hold for the new rows`);
  const tables = parts.links(ours.part).filter((l) => l.type === 'table');
  const isFiltered = [ours.text, ...tables.map((t) => parts.text(t.part))].some(
    (text) => [...tagsIn(text, 'filterColumn')].length > 0,
  );
  if (isFiltered) out.push(`a filter is on at "${ours.name}", and it has not looked at the new rows`);
  if (plan.isMoved && parts.names.some((n) => /vbaProject\.bin$/i.test(n)))
    out.push('rows went down, and a macro may still name the old places');
  return out;
}
