import { type ArrangePlan, areaAfter, reordered } from '../arrange.ts';
import { LIMITS, needsApp } from '../limits.ts';
import { letterOf } from '../refs.ts';
import type { OwnersWord } from '../signed.ts';
import { Unsigned } from '../unsign/unsign.ts';
import { type Tag, type Value, a1, bodiesIn, placesOf, rulesIn, tagsIn, valueIn } from './around.ts';
import { endsOf, inOrder, joined } from './follow.ts';
import { type Area, areaOf, meets, placed, rewritten, written } from './references.ts';
import { type RowAt, type Scanned, cellKey, readsOf, scan } from './scan.ts';
import { chartsIn, pivotsIn, sourceOf } from './shown-elsewhere.ts';
import { type Main, type Patched, type SpanKind, isProtected, readMain } from './workbook.ts';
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

const isDimension = (text: string, tag: Tag): boolean =>
  /^<(?:[\w.-]+:)?dimension\s/.test(text.slice(tag.from, tag.head));
const MOVES = 'would move or go';
/**
 * Takes rows out of a table and puts the others in order (rule 15b). Each row goes as a whole, with its formats and its
 * height. Whatever names some of these rows and not all is refused before anything is written.
 */
export function patchArranged(bytes: Buffer, plan: ArrangePlan, o: { onSigned?: OwnersWord }): Patched {
  const parts = new Parts(bytes);
  const unsigned = new Unsigned(parts, o.onSigned);
  if (unsigned.isInSheets)
    throw needsApp(
      'a signature or its day stands in the cells or is drawn over them, and rows that move would tear it from its place. First set a cell with `signed`, and then arrange the rows of that copy',
    );
  const work = new Arranging(parts, plan);
  const spans = work.spans();
  const manifest: ChangedSpan<SpanKind>[] = [];
  const next = new Map<string, Buffer>();
  for (const part of new Set([...spans.keys(), ...unsigned.touched])) {
    const made = writeSpans(part, work.textOf(part), unsigned.spans(part, spans.get(part) ?? []));
    manifest.push(...made.manifest);
    next.set(part, made.bytes);
  }
  const made = replaceParts(parts.zip, next, unsigned.parts);
  const { notes, takenOut, isUnsure } = unsigned.done(made, false);
  return {
    ...{ bytes: made, manifest, derived: [], emptied: [], takenOut, isUnsure },
    ...{ notUpdated: [], sends: [], asText: [] },
    notes: [...notes, ...plan.notes, ...work.notes()],
  };
}

class Arranging {
  readonly #parts: Parts;
  readonly #plan: ArrangePlan;
  readonly #main: Main;
  readonly #index: number;
  readonly #sheets: (Scanned | undefined)[];
  readonly #ours: Scanned;
  /** The rows of data, over the whole width of the sheet. */
  readonly #rows: Area;
  readonly #spans = new Map<string, Span<SpanKind>[]>();

  constructor(parts: Parts, plan: ArrangePlan) {
    [this.#parts, this.#plan] = [parts, plan];
    const main = readMain(parts);
    const index = main.known.sheets.indexOf(plan.sheet.toLowerCase());
    this.#sheets = main.sheets.map(({ name, link }, i) =>
      link?.type !== 'worksheet'
        ? undefined
        : scan(
            { index: i, name, part: link.part, text: parts.text(link.part) },
            main.known,
            { has: (row) => i === index && row >= plan.first },
            main.waysOut,
          ),
    );
    const ours = this.#sheets[index];
    if (ours === undefined) throw needsApp(`"${plan.sheet}" is no sheet of cells`);
    [this.#main, this.#index, this.#ours] = [main, index, ours];
    this.#rows = { sheet: index, top: plan.first, bottom: plan.last, left: 1, right: LIMITS.columns };
  }

  textOf(part: string): string {
    return this.#sheets.find((s) => s?.part === part)?.text ?? this.#parts.text(part);
  }
  #put(part: string, span: Span<SpanKind>): void {
    const list = this.#spans.get(part);
    if (list === undefined) this.#spans.set(part, [span]);
    else list.push(span);
  }

  spans(): ReadonlyMap<string, Span<SpanKind>[]> {
    this.#checkSheet();
    this.#checkFormulas();
    this.#checkBeside();
    for (const sheet of this.#sheets) if (sheet !== undefined) this.#around(sheet);
    this.#names();
    this.#tables();
    this.#move();
    return this.#spans;
  }

  /** Whether a place holds some of the rows that move, or, where rows go, stands below them. */
  #isTouched({ top, bottom }: { top: number; bottom: number }): boolean {
    const { first, last, gone } = this.#plan;
    return bottom >= first && (top <= last || gone.length > 0);
  }

  #checkSheet(): void {
    const { text, prefix: p, name, used, rows, bare, arrays } = this.#ours;
    const { last, gone } = this.#plan;
    if (isProtected(this.#ours)) throw needsApp(`the sheet "${name}" is protected`);
    if (gone.length > 0 && (used.bottom > last || [...rows.keys(), ...bare.keys()].some((r) => r > last)))
      throw needsApp(
        `something stands below the table on "${name}", and it would have to go up with all that names it`,
      );
    if (arrays.some((a) => meets(a, this.#rows)))
      throw needsApp(`a formula that fills several cells stands in the rows that ${MOVES}`);
    for (const [row, { attributes }] of rows)
      if (row <= last && Number(attribute(attributes, 'outlineLevel') ?? 0) > 0)
        throw needsApp(`the rows of the table on "${name}" are grouped`);
    for (const tag of tagsIn(text, 'mergeCell')) {
      const range = valueIn(tag, 'ref')?.text ?? '';
      const area = areaOf(this.#index, range);
      if (area !== null && this.#isTouched(area))
        throw needsApp(`the merged cells ${range} stand in the rows that ${MOVES}`);
    }
    for (const tag of tagsIn(text, 'hyperlink')) {
      const range = valueIn(tag, 'ref')?.text ?? '';
      const area = areaOf(this.#index, range);
      if (area !== null && this.#isTouched(area))
        throw needsApp(`${range} is a link, and it would stay behind when its row moves`);
    }
    const fixed = /<(?:[\w.-]+:)?(controls|oleObjects|scenarios|customSheetViews)[\s>]/.exec(text);
    if (fixed !== null) throw needsApp(`something on "${name}" is tied to its rows (${fixed[1]})`);
    for (const list of tagsIn(text, 'rowBreaks')) {
      const end = text.indexOf(`</${p}rowBreaks>`, list.head);
      for (const { attributes } of tagsIn(text, 'brk', list.head, end)) {
        const id = Number(attribute(attributes, 'id'));
        if (this.#isTouched({ top: id, bottom: id }))
          throw needsApp(`a page of "${name}" ends in the rows that ${MOVES}`);
      }
    }
  }

  /** The names of a formula's place, for whoever reads why it was refused. */
  #checkFormulas(): void {
    for (const sheet of this.#sheets)
      for (const f of sheet?.formulas ?? []) {
        const what = `${sheet?.name ?? ''}!${letterOf(f.column)}${f.row}`;
        if (meets(f.out, this.#rows)) throw needsApp(`${what} is a formula in the rows that ${MOVES}`);
        const areas = f.reads?.map((r) => placed(f, r)) ?? [null];
        if (areas.includes(null)) throw needsApp(`nobody can say which cells the formula ${what} reads`);
        if (areas.some((a) => a !== null && meets(a, this.#rows)))
          throw needsApp(`the formula ${what} reads the rows that ${MOVES}`);
      }
  }
  /** Whether a formula that stands in no cell reads these rows, or nobody can say it. */
  #isReading(formula: string, sheet: number): boolean {
    const reads = readsOf(formula, sheet, this.#main.known);
    return reads === null || reads.some((r) => meets(r, this.#rows));
  }

  /** Comments, pictures, charts and pivot tables. */
  #checkBeside(): void {
    const [parts, main, index] = [this.#parts, this.#main, this.#index];
    for (const { type, part } of parts.links(this.#ours.part)) {
      if (/^(?:comments|threadedComment)$/.test(type)) {
        for (const c of tagsIn(parts.text(part), 'comment|threadedComment')) {
          const at = areaOf(index, attribute(c.attributes, 'ref') ?? '');
          if (at === null || this.#isTouched(at))
            throw needsApp(`a comment stands in the rows that ${MOVES}`);
        }
      } else if (type === 'pivotTable') {
        const [place] = tagsIn(parts.text(part), 'location');
        const at = areaOf(index, attribute(place?.attributes ?? '', 'ref') ?? '');
        if (at === null || this.#isTouched(at))
          throw needsApp(`a pivot table stands in the rows that ${MOVES}`);
      } else if (type === 'drawing') {
        const text = parts.text(part);
        for (const anchor of tagsIn(text, 'oneCellAnchor|twoCellAnchor')) {
          const kind = /^<([\w.:-]+)/.exec(text.slice(anchor.from, anchor.from + 80))?.[1] ?? '';
          const end = text.indexOf(`</${kind}>`, anchor.head);
          // Both count from 0.
          const rows = [...bodiesIn(text, 'row', anchor.head, end)].map((v) => Number(v.text) + 1);
          if (rows.length === 0 || this.#isTouched({ top: Math.min(...rows), bottom: Math.max(...rows) }))
            throw needsApp(`a picture or a chart stands over the rows that ${MOVES}`);
        }
      }
    }
    for (const { reads, says, sheet } of chartsIn(parts, main))
      if (reads.some((f) => this.#isReading(f, sheet)))
        throw needsApp(`${says} shows the rows that ${MOVES}`);
    for (const { source, says } of pivotsIn(parts, main)) {
      if (source === undefined) continue;
      const areas = sourceOf(source, main);
      if (areas === null || areas.some((a) => meets(a, this.#rows)))
        throw needsApp(`${says} is worked out from the rows that ${MOVES}`);
    }
  }

  /** The rows of an area afterwards. `what`: how a reader finds it. */
  #after(area: Area, what: string): [number, number] {
    const { last, gone } = this.#plan;
    if (gone.length > 0 && area.top > last)
      throw needsApp(`${what} stands below the table and would have to go up`);
    const rows = areaAfter(this.#plan, area);
    if (rows === null) throw needsApp(`${what} speaks of some of the rows that ${MOVES}, and not of all`);
    return rows;
  }
  #set(part: string, value: Value, next: string): void {
    if (next !== value.text) this.#put(part, { from: value.from, to: value.to, text: next, kind: 'range' });
  }
  #list(part: string, value: Value, sheet: number, what: string): void {
    const next = placesOf(sheet, value.text).map(({ said, area }) => {
      const [top, bottom] = this.#after(area, what);
      return top === area.top && bottom === area.bottom ? said : a1(area, [top, bottom]);
    });
    if (next.length > 0) this.#set(part, value, next.join(' '));
  }

  /** What stands in the part of a sheet around its cells and names some of them. */
  #around(sheet: Scanned): void {
    const { text, part, prefix: p, index, name } = sheet;
    const isOurs = index === this.#index;
    const start = text.indexOf(`<${p}sheetData`);
    const end = Math.max(start, text.indexOf(`</${p}sheetData>`));
    for (const [from, to] of [
      [0, start],
      [end, text.length],
    ] as const) {
      this.#rules(sheet, from, to);
      for (const tag of tagsIn(text, 'hyperlink', from, to)) {
        const said = written(attribute(tag.attributes, 'location') ?? '').replace(/^#/, '');
        if (said.includes('!') && this.#isReading(said, index))
          throw needsApp(`a link on "${name}" leads to the rows that ${MOVES}`);
      }
      if (!isOurs) continue;
      for (const [names, key] of [
        ['dimension|autoFilter|sortState|sortCondition', 'ref'],
        ['protectedRange|ignoredError', 'sqref'],
      ] as const)
        for (const tag of tagsIn(text, names, from, to)) {
          const value = valueIn(tag, key);
          if (value === null) continue;
          const [area] = placesOf(index, value.text);
          // The used range is a hint, and apps leave old ones behind.
          if (isDimension(text, tag) && area !== undefined && areaAfter(this.#plan, area.area) === null)
            continue;
          this.#list(part, value, index, `a setting of "${name}" for ${value.text}`);
        }
    }
  }

  /** Formats and rules for values. One that holds for all of the rows says the same of each, wherever it stands. */
  #rules(sheet: Scanned, from: number, to: number): void {
    const { text, part, index } = sheet;
    for (const { tag, kind, close, cells, areas, what } of rulesIn(sheet, from, to)) {
      const formulas = [
        ...[...bodiesIn(text, 'formula|formula1|formula2|f', tag.head, close)].map((v) => v.text),
        ...[...tagsIn(text, 'cfvo', tag.head, close)].flatMap((c) => valueIn(c, 'val')?.text ?? []),
      ];
      if (formulas.some((f) => !this.#isOfItsRow(written(f), index, kind === 'sparkline' ? [] : areas)))
        throw needsApp(`${what} looks at the rows that ${MOVES}`);
      if (index === this.#index && cells !== null) this.#list(part, cells, index, what);
    }
  }
  /** Whether the formula of a rule looks at none of our rows but the one for which it is asked. */
  #isOfItsRow(formula: string, sheet: number, areas: readonly Area[]): boolean {
    const reads = readsOf(formula, sheet, this.#main.known);
    if (reads === null) return false;
    const top = Math.min(...areas.map((a) => a.top));
    const height = areas.length === 0 ? 0 : Math.max(...areas.map((a) => a.bottom)) - top;
    return reads.every((r) => {
      const [topMoves, , bottomMoves] = r.moves;
      if (sheet === this.#index && topMoves && bottomMoves && r.top === top && r.bottom === top) return true;
      const reach = { ...r, bottom: r.bottom + (topMoves || bottomMoves ? height : 0) };
      return !meets(reach, this.#rows);
    });
  }

  #names(): void {
    const { text, part, known } = this.#main;
    for (const tag of tagsIn(text, 'definedName')) {
      if (tag.attributes.endsWith('/')) continue;
      const end = text.indexOf('<', tag.head);
      const value = { from: tag.head, to: end, text: text.slice(tag.head, end) };
      const scope = Number(attribute(tag.attributes, 'localSheetId') ?? 0);
      const what = `the name "${written(attribute(tag.attributes, 'name') ?? '')}"`;
      const old = written(value.text);
      const reads = readsOf(old, scope, known);
      if (reads === null) throw needsApp(`nobody can say which cells ${what} means`);
      if (!reads.some((r) => r.sheet === this.#index)) continue;
      const next = rewritten(old, scope, known, (cells, sheets) => {
        const found = sheets !== 'outside' && sheets.includes(this.#index) ? endsOf(cells) : null;
        if (found === null) return cells;
        const { ends, reach } = found;
        return joined(ends, inOrder(ends, this.#after({ ...reach, sheet: this.#index }, what)));
      });
      if (next !== old) this.#set(part, value, bytesOf(escaped(next)));
    }
  }

  #tables(): void {
    const parts = this.#parts;
    this.#main.sheets.forEach(({ link }, sheet) => {
      const all = link === undefined ? [] : parts.links(link.part).filter((l) => l.type === 'table');
      for (const { part } of all) {
        const text = parts.text(part);
        const [head] = tagsIn(text, 'table');
        if (head === undefined) continue;
        const says = `the table "${written(attribute(head.attributes, 'displayName') ?? '')}"`;
        for (const f of bodiesIn(text, 'calculatedColumnFormula|totalsRowFormula', head.head, text.length))
          if (this.#isReading(written(f.text), sheet))
            throw needsApp(`${says} has a formula for the rows that ${MOVES}`);
        if (sheet !== this.#index) continue;
        const at = areaOf(sheet, attribute(head.attributes, 'ref') ?? '');
        if (at !== null && meets(at, this.#rows) && attribute(head.attributes, 'tableType') !== undefined)
          throw needsApp(`${says} is filled from outside, and its next refresh would put the rows back`);
        for (const tag of [head, ...tagsIn(text, 'autoFilter|sortState|sortCondition', head.head)] as Tag[]) {
          const value = valueIn(tag, 'ref');
          if (value !== null) this.#list(part, value, sheet, says);
        }
      }
    });
  }

  /** The rows in their new order, each with its new number and all else that it had. */
  #move(): void {
    const { text, prefix: p, rows, cells, part } = this.#ours;
    const { first, last } = this.#plan;
    const close = `</${p}row>`.length;
    const lines = new Map<number, RowAt & { to: number }>();
    for (const [row, r] of rows) if (row >= first && row <= last) lines.set(row, { ...r, to: r.end + close });
    const span = reordered(text, lines, this.#plan, (old, row, to) => {
      const line = lines.get(row);
      if (line === undefined || row === to) return old;
      const tags: Tag[] = [line, ...line.cells.flatMap((c) => cells.get(cellKey(row, c.column)) ?? [])];
      let [out, at] = ['', line.from];
      for (const tag of tags) {
        const value = valueIn(tag, 'r');
        // A row or a cell without a place of its own is known by those before it.
        if (value === null) continue;
        out += text.slice(at, value.to - String(row).length) + String(to);
        at = value.to;
      }
      return out + text.slice(at, line.to);
    });
    this.#put(part, { ...span, kind: 'row' });
  }

  notes(): string[] {
    const { text, rows, cells } = this.#ours;
    const { first, last, order } = this.#plan;
    const looks = new Set<string>();
    for (const [row, r] of rows)
      if (row >= first && row <= last)
        looks.add(
          r.cells
            .map(
              (c) =>
                `${c.column}:${attribute(cells.get(cellKey(row, c.column))?.attributes ?? '', 's') ?? ''}`,
            )
            .join(),
        );
    const out: string[] = [];
    if (looks.size > 1 && order.some((row, i) => row !== first + i))
      out.push(
        'the rows do not all look alike, and each kept its look, so coloured stripes may be out of turn',
      );
    const tables = this.#parts.links(this.#ours.part).filter((l) => l.type === 'table');
    if (
      [text, ...tables.map((t) => this.#parts.text(t.part))].some(
        (x) => [...tagsIn(x, 'filterColumn')].length > 0,
      )
    )
      out.push(`a filter is on at "${this.#ours.name}", and it has not looked at the rows again`);
    if (this.#parts.names.some((n) => /vbaProject\.bin$/i.test(n)))
      out.push('a macro may still name the old places');
    return out;
  }
}
