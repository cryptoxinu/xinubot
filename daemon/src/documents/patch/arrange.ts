import { type ArrangePlan, areaAfter, reordered } from '../arrange.ts';
import { LIMITS, needsApp, tooLarge } from '../limits.ts';
import { letterOf } from '../refs.ts';
import type { OwnersWord } from '../signed.ts';
import { Unsigned } from '../unsign/unsign.ts';
import { plainCall } from '../xlsx/formula.ts';
import { After, MOVES } from './after.ts';
import { type Tag, type Value, a1, bodiesIn, placesOf, rulesIn, tagsIn, valueIn } from './around.ts';
import { filled } from './follow.ts';
import { type Area, type Formula, areaOf, dependants, meets, placed, written } from './references.ts';
import { renumber } from './rows.ts';
import { type RowAt, type Scanned, cellKey, readsOf, scan } from './scan.ts';
import { chartsIn, notUpdatedOf, pivotsIn, sourceOf } from './shown-elsewhere.ts';
import { type Main, type Patched, type SpanKind, clear, flag, isProtected, readMain } from './workbook.ts';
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
/** What a formula makes of the place at which it stands. */
const BY_PLACE = /\b(?:ROW|CELL)\s*\(/i;
/**
 * Takes rows out of a table and puts the others in order (rule 15b). Each row goes as a whole, with its formats and its
 * height, and what stands below goes up. Whatever names all of these rows, or places outside of them, follows. What
 * names some of them and not all is refused before anything is written.
 */
export function patchArranged(bytes: Buffer, plan: ArrangePlan, o: { onSigned?: OwnersWord }): Patched {
  const parts = new Parts(bytes);
  const unsigned = new Unsigned(parts, o.onSigned);
  if (unsigned.isInSheets)
    throw needsApp(
      'a signature or its day stands in the cells or is drawn over them, and rows that move would tear it from its place. First set a cell with `signed`, and then arrange the rows of that copy',
    );
  const work = new Arranging(parts, plan);
  const { spans, derived, sends, notUpdated } = work.done();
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
    ...{ bytes: made, manifest, derived, emptied: [], takenOut, isUnsure, notUpdated, sends, asText: [] },
    notes: [...notes, ...plan.notes, ...work.notes()],
  };
}

/** A formula with its text for its own cell, and what that says afterwards. */
interface Moving {
  f: Formula;
  tag: string;
  next: string;
  /** Whether it has to stand for itself, where several cells shared one. */
  isOwn: boolean;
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
  readonly #after: After;
  readonly #spans = new Map<string, Span<SpanKind>[]>();
  /** The rows of data in the text of their sheet, and what changes in them: they are written anew as one piece. */
  readonly #lines = new Map<number, RowAt & { to: number }>();
  readonly #data: { from: number; to: number };
  readonly #inside: Span<SpanKind>[] = [];
  readonly #gone: ReadonlySet<number>;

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
    this.#after = new After(plan, index, main.known);
    this.#gone = new Set(plan.gone);
    const close = `</${ours.prefix}row>`.length;
    for (const [row, r] of ours.rows)
      if (row >= plan.first && row <= plan.last) this.#lines.set(row, { ...r, to: r.end + close });
    this.#data = {
      from: this.#lines.get(plan.first)?.from ?? Infinity,
      to: this.#lines.get(plan.last)?.to ?? Infinity,
    };
  }

  textOf(part: string): string {
    return this.#sheets.find((s) => s?.part === part)?.text ?? this.#parts.text(part);
  }
  readonly #put = (part: string, span: Span<SpanKind>): void => {
    if (part === this.#ours.part && span.from >= this.#data.from && span.to <= this.#data.to) {
      this.#inside.push(span);
      return;
    }
    const list = this.#spans.get(part);
    if (list === undefined) this.#spans.set(part, [span]);
    else list.push(span);
  };

  done(): {
    spans: ReadonlyMap<string, Span<SpanKind>[]>;
  } & Pick<Patched, 'derived' | 'sends' | 'notUpdated'> {
    this.#checkSheet();
    const stale = this.#formulas();
    this.#beside();
    for (const sheet of this.#sheets) if (sheet !== undefined) this.#around(sheet);
    this.#names();
    this.#tables();
    const { last, gone } = this.#plan;
    if (gone.length > 0) {
      renumber(this.#ours, last, (row) => this.#after.row(row), this.#put);
      this.#chain();
    }
    const told = this.#empty(stale);
    this.#move();
    return { spans: this.#spans, ...told };
  }

  /** Whether a place holds some of the rows that move, or, where rows go, stands below them. */
  #isTouched({ top, bottom }: { top: number; bottom: number }): boolean {
    const { first, last, gone } = this.#plan;
    return bottom >= first && (top <= last || gone.length > 0);
  }

  #checkSheet(): void {
    const { text, prefix: p, name, rows, arrays } = this.#ours;
    const { last } = this.#plan;
    if (isProtected(this.#ours)) throw needsApp(`the sheet "${name}" is protected`);
    if (arrays.some((a) => meets(a, this.#rows)))
      throw needsApp(`a formula that fills several cells stands in the rows that ${MOVES}`);
    for (const [row, { attributes }] of rows)
      if (row <= last && Number(attribute(attributes, 'outlineLevel') ?? 0) > 0)
        throw needsApp(`the rows of the table on "${name}" are grouped`);
    for (const [names, says] of [
      ['mergeCell', (range: string) => `the merged cells ${range} stand in the rows that ${MOVES}`],
      ['hyperlink', (range: string) => `${range} is a link, and it would stay behind when its row moves`],
    ] as const)
      for (const tag of tagsIn(text, names)) {
        const range = valueIn(tag, 'ref')?.text ?? '';
        const area = areaOf(this.#index, range);
        if (area !== null && meets(area, this.#rows)) throw needsApp(says(range));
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

  #nameOf(f: Pick<Formula, 'sheet' | 'row' | 'column'>): string {
    return `${this.#main.sheets[f.sheet]?.name ?? ''}!${letterOf(f.column)}${f.row}`;
  }
  /** Writes every formula anew that says something else afterwards. Gives those whose result may be another one. */
  #formulas(): Formula[] {
    const { gone, last } = this.#plan;
    const stale: Formula[] = [];
    for (const sheet of this.#sheets) {
      const groups = new Map<string, Moving[]>();
      for (const f of sheet?.formulas ?? []) {
        const what = this.#nameOf(f);
        const isOurs = f.sheet === this.#index;
        const isInside = isOurs && this.#lines.has(f.row);
        const tag = sheet?.text.slice(f.at.from, f.at.body) ?? '';
        const own = filled(f.text, f.sheet, this.#main.known, f.down, f.along);
        // One that goes with its row reads nothing any more.
        const isGone = isInside && this.#gone.has(f.row);
        const isWide = !isGone && this.#readsAll(f, isInside, what);
        const next = isGone ? own : this.#after.cell(own, f.sheet, isInside ? f.row : null, what);
        const isMoved = isInside || (isOurs && f.row > last && gone.length > 0);
        // The same figures in another order come to the same.
        if (isWide && (gone.length > 0 || plainCall(own) === null)) stale.push(f);
        else if (!isGone && (isMoved || next !== own) && BY_PLACE.test(own)) stale.push(f);
        if (f.isShared) {
          const id = attribute(tag, 'si') ?? '';
          const group = groups.get(id) ?? [];
          if (group.length === 0) groups.set(id, group);
          group.push({ f, tag, next, isOwn: isMoved || next !== own });
        } else if (next !== own && sheet !== undefined)
          this.#put(sheet.part, {
            ...{ from: f.at.body, to: f.at.end, kind: 'formula' },
            text: bytesOf(escaped(next)),
          });
        if (isMoved && !isInside && attribute(tag, 't') === 'array' && sheet !== undefined) {
          const attributes = tag.slice(tag.search(/\s/), -1);
          const ref = valueIn({ from: f.at.from, head: f.at.body, attributes }, 'ref');
          if (ref !== null) this.#list(sheet.part, ref, f.sheet, what);
        }
      }
      for (const group of groups.values())
        if (sheet !== undefined && group.some((x) => x.isOwn))
          for (const { f, tag, next } of group) {
            const rest = tag
              .replace(/^<[^\s/>]+/, '')
              .replace(/\/?>$/, '')
              .replaceAll(/\s+(?:t|ref|si)\s*=\s*(?:"[^"]*"|'[^']*')/g, '')
              .trimEnd();
            const p = sheet.prefix;
            this.#put(sheet.part, {
              ...{ from: f.at.from, to: f.at.to, kind: 'formula' },
              text: `<${p}f${rest}>${bytesOf(escaped(next))}</${p}f>`,
            });
          }
    }
    return stale;
  }
  /** Whether a formula reads all of the rows. One that reads some of them is refused, but for its own. */
  #readsAll(f: Formula, isInside: boolean, what: string): boolean {
    const { first, last } = this.#plan;
    let isWide = false;
    for (const r of f.reads ?? [null]) {
      const area = r === null ? null : placed(f, r);
      if (r === null || area === null) throw needsApp(`nobody can say which cells the formula ${what} reads`);
      if (!meets(area, this.#rows)) continue;
      if (isInside && (r.ownRow === true || (area.top === f.row && area.bottom === f.row))) continue;
      const isAll = area.top <= first && area.bottom >= last;
      if (!isAll || (isInside && (r.moves[0] || r.moves[2])))
        throw needsApp(`the formula ${what} reads some of the rows that ${MOVES}, and not all`);
      isWide = true;
    }
    return isWide;
  }

  /** Takes away each stored result that may be another one now, and has the app work it out. */
  #empty(stale: readonly Formula[]): Pick<Patched, 'derived' | 'sends' | 'notUpdated'> {
    const main = this.#main;
    const isGone = (f: Formula): boolean => f.sheet === this.#index && this.#gone.has(f.row);
    const all = this.#sheets.flatMap((s) => s?.formulas ?? []).filter((f) => !isGone(f));
    const found =
      stale.length === 0
        ? new Set<Formula>()
        : dependants(
            all,
            stale.map((f) => f.out),
          );
    if (found === null)
      throw tooLarge('too many formulas hang on each other in this workbook to be followed here');
    for (const f of stale) found.add(f);
    const derived: Patched['derived'] = [];
    for (const sheet of this.#sheets) {
      const areas = [...found].filter((f) => f.sheet === sheet?.index).map((f) => f.out);
      if (sheet !== undefined && areas.length > 0) clear(sheet, areas, this.#put, derived);
    }
    const notUpdated = notUpdatedOf(
      this.#parts,
      main,
      [...found].map((f) => f.out),
    );
    const calc = new RegExp(`<${main.prefix}calcPr(?=[\\s/>])([^>]*?)(/?)>`).exec(main.text);
    if (found.size > 0 && attribute(calc?.[1] ?? '', 'calcMode') === 'manual')
      throw needsApp(
        'the workbook calculates only by hand, and formulas hang on these rows: nobody would see that their results are missing',
      );
    if (found.size > 0 || notUpdated.length > 0) flag(main, calc, (span) => this.#put(main.part, span));
    return {
      notUpdated,
      derived: derived.map(({ sheet, ref }) => {
        const at = sheet === this.#ours.name ? areaOf(0, ref) : null;
        return { sheet, ref: at === null ? ref : `${letterOf(at.left)}${this.#after.row(at.top)}` };
      }),
      sends: [...found]
        .sort((a, b) => a.sheet - b.sheet || a.row - b.row || a.column - b.column)
        .flatMap((f) => {
          const row = f.sheet === this.#index ? this.#after.row(f.row) : f.row;
          return f.waysOut.map((way) => `${this.#nameOf({ ...f, row })} (${way})`);
        }),
    };
  }
  /** Whether a formula that stands in no cell reads these rows or something that goes up, or nobody can say it. */
  #isReading(formula: string, sheet: number): boolean {
    const reads = readsOf(formula, sheet, this.#main.known);
    return reads === null || reads.some((r) => this.#isTorn(r));
  }
  #isTorn(area: Area): boolean {
    return area.sheet === this.#index && this.#isTouched(area);
  }

  /** Comments, pictures, charts and pivot tables. */
  #beside(): void {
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
          const values = [...bodiesIn(text, 'row', anchor.head, end)];
          // They count from 0.
          const rows = values.map((v) => Number(v.text) + 1);
          const [top, bottom] = [Math.min(...rows), Math.max(...rows)];
          if (rows.length === 0 || !this.#isTouched({ top, bottom })) continue;
          if (top > this.#plan.last)
            for (const v of values)
              this.#put(part, {
                ...{ from: v.from, to: v.to, kind: 'place' },
                text: String(Number(v.text) - this.#plan.gone.length),
              });
          // A chart belongs to no row, wherever it stands. A picture may be that of one.
          else if (!/<(?:[\w.-]+:)?graphicFrame[\s>]/.test(text.slice(anchor.head, end)))
            throw needsApp(`a picture stands over the rows that ${MOVES}`);
        }
      }
    }
    for (const { reads, says, sheet } of chartsIn(parts, main))
      if (reads.some((f) => this.#isReading(f, sheet)))
        throw needsApp(`${says} shows the rows that ${MOVES}`);
    for (const { source, says } of pivotsIn(parts, main)) {
      if (source === undefined) continue;
      const areas = sourceOf(source, main);
      if (areas === null || areas.some((a) => this.#isTorn(a)))
        throw needsApp(`${says} is worked out from the rows that ${MOVES}`);
    }
  }

  /** The rows of an area afterwards. `what`: how a reader finds it. */
  #rowsOf(area: Area, what: string): [number, number] {
    const rows = areaAfter(this.#plan, area);
    if (rows === null) throw needsApp(`${what} speaks of some of the rows that ${MOVES}, and not of all`);
    return rows;
  }
  #set(part: string, value: Value, next: string): void {
    if (next !== value.text) this.#put(part, { from: value.from, to: value.to, text: next, kind: 'range' });
  }
  /** `next`: the new text of a formula; it is written only where it differs. */
  #formula(part: string, value: Value, next: (text: string) => string): void {
    const old = written(value.text);
    const now = next(old);
    if (now !== old)
      this.#set(part, value, bytesOf(escaped(now)).replaceAll('"', '&quot;').replaceAll("'", '&apos;'));
  }
  #list(part: string, value: Value, sheet: number, what: string): void {
    const next = placesOf(sheet, value.text).map(({ said, area }) => {
      const [top, bottom] = this.#rowsOf(area, what);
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
        const value = valueIn(tag, 'location');
        if (value?.text.includes('!') !== true) continue;
        this.#formula(part, value, (said) => {
          const sign = said.startsWith('#') ? '#' : '';
          return `${sign}${this.#after.cell(said.slice(sign.length), index, null, `a link on "${name}"`)}`;
        });
      }
      if (!isOurs) continue;
      for (const [names, key] of [
        ['dimension|autoFilter|sortState|sortCondition|mergeCell|hyperlink', 'ref'],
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
      const next = (f: string): string => {
        if (readsOf(f, index, this.#main.known) === null)
          throw needsApp(`nobody can say which cells ${what} reads`);
        return kind === 'sparkline'
          ? this.#after.cell(f, index, null, what)
          : this.#after.rule(f, index, areas, what);
      };
      for (const f of bodiesIn(text, 'formula|formula1|formula2|f', tag.head, close))
        this.#formula(part, f, next);
      for (const c of tagsIn(text, 'cfvo', tag.head, close)) {
        const value = valueIn(c, 'val');
        if (value !== null && /[A-Za-z]/.test(value.text)) this.#formula(part, value, next);
      }
      if (index === this.#index && cells !== null) this.#list(part, cells, index, what);
    }
  }

  #names(): void {
    const { text, part, known } = this.#main;
    for (const tag of tagsIn(text, 'definedName')) {
      if (tag.attributes.endsWith('/')) continue;
      const end = text.indexOf('<', tag.head);
      const value = { from: tag.head, to: end, text: text.slice(tag.head, end) };
      const scope = Number(attribute(tag.attributes, 'localSheetId') ?? 0);
      const what = `the name "${written(attribute(tag.attributes, 'name') ?? '')}"`;
      if (readsOf(written(value.text), scope, known) === null)
        throw needsApp(`nobody can say which cells ${what} means`);
      this.#formula(part, value, (f) => this.#after.fixed(f, scope, what));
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
        const at = areaOf(sheet, attribute(head.attributes, 'ref') ?? '');
        // It is written for the first row, and one that names its own row says the same in each.
        const first = (at?.top ?? 0) + Number(attribute(head.attributes, 'headerRowCount') ?? 1);
        for (const f of bodiesIn(text, 'calculatedColumnFormula', head.head, text.length))
          this.#formula(part, f, (x) =>
            this.#after.fixed(
              x,
              sheet,
              `the formula of a column of ${says}`,
              sheet === this.#index ? first : undefined,
            ),
          );
        for (const f of bodiesIn(text, 'totalsRowFormula', head.head, text.length))
          this.#formula(part, f, (x) => this.#after.cell(x, sheet, null, `a total of ${says}`));
        if (sheet !== this.#index) continue;
        if (at !== null && meets(at, this.#rows) && attribute(head.attributes, 'tableType') !== undefined)
          throw needsApp(`${says} is filled from outside, and its next refresh would put the rows back`);
        for (const tag of [head, ...tagsIn(text, 'autoFilter|sortState|sortCondition', head.head)] as Tag[]) {
          const value = valueIn(tag, 'ref');
          if (value !== null) this.#list(part, value, sheet, says);
        }
      }
    });
  }

  /** The order in which the app has worked out the formulas. An entry for a cell without one would be a damaged file. */
  #chain(): void {
    const part = this.#parts.links(this.#main.part).find((l) => l.type === 'calcChain')?.part;
    if (part === undefined) return;
    const text = this.#parts.text(part);
    const [entry] = [...tagsIn(this.#main.text, 'sheet')].slice(this.#index);
    const id = attribute(entry?.attributes ?? '', 'sheetId') ?? '';
    // An entry without a sheet belongs to that of the one before it, which may go.
    let [own, said, left] = ['', '', 0];
    for (const tag of tagsIn(text, 'c')) {
      const named = attribute(tag.attributes, 'i');
      own = named ?? own;
      const value = own === id ? valueIn(tag, 'r') : null;
      const at = value === null ? null : areaOf(this.#index, value.text);
      if (at !== null && this.#gone.has(at.top)) {
        this.#put(part, { from: tag.from, to: tag.head, text: '', kind: 'place' });
        continue;
      }
      left++;
      const place = at === null ? '' : `${letterOf(at.left)}${this.#after.row(at.top)}`;
      if (value !== null && place !== value.text)
        this.#put(part, { from: value.from, to: value.to, text: place, kind: 'place' });
      if (named === undefined && own !== said) {
        const to = tag.head - (tag.attributes.endsWith('/') ? 2 : 1);
        this.#put(part, { from: to, to, text: ` i="${own}"`, kind: 'place' });
      }
      said = own;
    }
    if (left === 0) throw needsApp(`all formulas of the workbook stand in the rows that go`);
  }

  /** The rows in their new order, each with its new number and all else that it had. */
  #move(): void {
    const { text, cells, part } = this.#ours;
    const changes = [...this.#inside].sort((a, b) => a.from - b.from);
    const inLine = new Map<number, Span<SpanKind>[]>();
    let next = 0;
    for (const [row, line] of [...this.#lines].sort((a, b) => a[0] - b[0])) {
      const start = next;
      while ((changes[next]?.to ?? Infinity) <= line.to) next++;
      inLine.set(row, changes.slice(start, next));
    }
    const span = reordered(text, this.#lines, this.#plan, (old, row, to) => {
      const line = this.#lines.get(row);
      if (line === undefined) return old;
      const own = inLine.get(row) ?? [];
      if (row !== to)
        for (const tag of [line, ...line.cells.flatMap((c) => cells.get(cellKey(row, c.column)) ?? [])]) {
          const value = valueIn(tag, 'r');
          // A row or a cell without a place of its own is known by those before it.
          if (value !== null)
            own.push({
              ...{ from: value.to - String(row).length, to: value.to, kind: 'place' },
              text: String(to),
            });
        }
      let [out, at] = ['', line.from];
      for (const c of own.sort((a, b) => a.from - b.from)) {
        out += text.slice(at, c.from) + c.text;
        at = c.to;
      }
      return out + text.slice(at, line.to);
    });
    const { from, to } = this.#data;
    const [list = []] = [this.#spans.get(part)];
    this.#spans.set(part, [...list, { from, to, text: span.text, kind: 'row' }]);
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
