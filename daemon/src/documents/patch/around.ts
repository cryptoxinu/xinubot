import { type RowsPlan, coverAfter, reachAfter, rowAfter, whyMoved } from '../append.ts';
import { needsApp } from '../limits.ts';
import { letterOf, parseRange } from '../refs.ts';
import type { Follow } from './follow.ts';
import { type Area, areaOf, meets, written } from './references.ts';
import type { Scanned } from './scan.ts';
import type { Main, Put } from './workbook.ts';
import { type Parts, attribute, bytesOf, escaped } from './zip.ts';

/** A value in a tag and where it stands in its part. */
export interface Value {
  from: number;
  to: number;
  text: string;
}
export interface Tag {
  /** Where the element begins and where its tag ends. */
  from: number;
  head: number;
  attributes: string;
}
/** Every tag of this name in a stretch of a part, whatever its prefix. */
export function* tagsIn(text: string, name: string, from = 0, to = text.length): Generator<Tag> {
  const pattern = new RegExp(`<(?:[\\w.-]+:)?(?:${name})(?=[\\s/>])([^>]*)>`, 'g');
  pattern.lastIndex = from;
  for (let m = pattern.exec(text); m !== null && m.index < to; m = pattern.exec(text))
    yield { from: m.index, head: pattern.lastIndex, attributes: m[1] ?? '' };
}
export function valueIn(tag: Tag, name: string): Value | null {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(tag.attributes);
  if (m === null) return null;
  const text = m[1] ?? m[2] ?? '';
  const to = tag.head - 1 - tag.attributes.length + m.index + m[0].length - 1;
  return { from: to - text.length, to, text };
}
/** The text of each element of this name. */
export function* bodiesIn(text: string, name: string, from: number, to: number): Generator<Value> {
  for (const tag of tagsIn(text, name, from, to)) {
    if (tag.attributes.endsWith('/')) continue;
    const end = text.indexOf('<', tag.head);
    yield { from: tag.head, to: end, text: text.slice(tag.head, end) };
  }
}

/** Places in a list of them, each with its own text. Whole columns hold every row already. */
export const placesOf = (sheet: number, text: string): { said: string; area: Area }[] =>
  text
    .trim()
    .split(/\s+/)
    .flatMap((said) => {
      const range = areaOf(sheet, said) ?? parseRange(said);
      return range === null ? [] : [{ said, area: { ...range, sheet } }];
    });
export const a1 = (a: Area, [top, bottom]: readonly [number, number]): string =>
  a.top === a.bottom && a.left === a.right && top === bottom
    ? `${letterOf(a.left)}${top}`
    : `${letterOf(a.left)}${top}:${letterOf(a.right)}${bottom}`;

/** A format with a rule, a rule for values or a small chart: its element, the cells that it holds for, and its name. */
export interface Rule {
  tag: Tag;
  kind: string;
  /** Where its element ends. */
  close: number;
  cells: Value | null;
  places: { said: string; area: Area }[];
  areas: Area[];
  what: string;
}
export function rulesIn({ text, index, name }: Scanned, from: number, to: number): Rule[] {
  return [...tagsIn(text, 'conditionalFormatting|dataValidation|sparkline', from, to)].map((tag) => {
    const kind = /^<(?:[\w.-]+:)?(\w+)/.exec(text.slice(tag.from, tag.from + 80))?.[1] ?? '';
    const close = tag.attributes.endsWith('/')
      ? tag.head
      : tag.head + text.slice(tag.head).search(new RegExp(`</(?:[\\w.-]+:)?${kind}>`));
    const cells = valueIn(tag, 'sqref') ?? [...bodiesIn(text, 'sqref', tag.head, close)][0] ?? null;
    const places = placesOf(index, cells?.text ?? '');
    const what = `a ${kind === 'dataValidation' ? 'rule for values' : kind === 'sparkline' ? 'small chart' : 'format with a rule'} on "${name}"`;
    return { tag, kind, close, cells, places, areas: places.map((x) => x.area), what };
  });
}

interface Known {
  parts: Parts;
  main: Main;
  plan: RowsPlan;
  index: number;
  follow: Follow;
  put: Put;
}
/** All that stands around the cells of the workbook and names some of them: each follows the new rows. */
export class Around {
  /** Rules and formats that end with the old data. */
  readonly short: string[] = [];
  readonly #o: Known;
  constructor(o: Known) {
    this.#o = o;
  }
  #set(part: string, value: Value, next: string): void {
    if (next !== value.text) this.#o.put(part, { from: value.from, to: value.to, text: next, kind: 'range' });
  }
  /** `next`: the new text of a formula; it is written only where it differs. */
  #formula(part: string, value: Value, next: (text: string) => string): void {
    const old = written(value.text);
    const now = next(old);
    if (now !== old)
      this.#set(part, value, bytesOf(escaped(now)).replaceAll('"', '&quot;').replaceAll("'", '&apos;'));
  }

  sheet(sheet: Scanned): void {
    const { text, part, prefix: p, index } = sheet;
    const start = text.indexOf(`<${p}sheetData`);
    const end = text.indexOf(`</${p}sheetData>`);
    const isOurs = index === this.#o.index;
    for (const [from, to] of [
      [0, start],
      [end, text.length],
    ] as const) {
      this.#rules(sheet, from, to);
      if (isOurs) this.#places(part, text, from, to);
      for (const tag of tagsIn(text, 'hyperlink', from, to)) this.#link(part, tag, index);
    }
  }

  /** Formats and rules for values: their cells, and the formulas in them. */
  #rules(sheet: Scanned, from: number, to: number): void {
    const { text, part, index } = sheet;
    const { follow, plan } = this.#o;
    const isOurs = index === this.#o.index;
    const all = rulesIn(sheet, from, to);
    for (const { tag, kind, close, cells, places, areas, what } of all) {
      const next = (f: string): string =>
        kind === 'sparkline' ? follow.cell(f, null, what) : follow.rule(f, index, areas, what);
      for (const value of bodiesIn(text, 'formula|formula1|formula2|f', tag.head, close))
        this.#formula(part, value, next);
      for (const cfvo of tagsIn(text, 'cfvo', tag.head, close)) {
        const value = valueIn(cfvo, 'val');
        if (value !== null && /[A-Za-z]/.test(value.text)) this.#formula(part, value, next);
      }
      if (!isOurs || cells === null) continue;
      const mapped = areas.map((a): [number, number] =>
        kind === 'sparkline' ? [rowAfter(plan, a.top), rowAfter(plan, a.bottom)] : coverAfter(plan, a),
      );
      // Two rules for one cell are a damaged file.
      const isFree = (i: number): boolean =>
        kind !== 'dataValidation' ||
        plan.isMoved ||
        !all.some(
          (o) =>
            o.kind === kind &&
            o.tag !== tag &&
            o.areas.some((b) =>
              meets(b, { ...(areas[i] as Area), top: plan.last + 1, bottom: mapped[i]?.[1] ?? 0 }),
            ),
        );
      const rows = mapped.map(([top, bottom], i): [number, number] =>
        isFree(i) ? [top, bottom] : [top, rowAfter(plan, areas[i]?.bottom ?? 0)],
      );
      if (areas.some((a, i) => this.#isShort(a, rows[i]?.[1] ?? 0))) this.short.push(what);
      this.#list(part, cells, places, rows);
    }
  }
  #list(
    part: string,
    value: Value,
    places: readonly { said: string; area: Area }[],
    rows: readonly (readonly [number, number])[],
  ): void {
    const next = places.map(({ said, area: a }, i) => {
      const r = rows[i] ?? [a.top, a.bottom];
      return { isSame: r[0] === a.top && r[1] === a.bottom, said, now: a1(a, r) };
    });
    if (next.every((n) => n.isSame)) return;
    this.#set(part, value, next.map((n) => (n.isSame ? n.said : n.now)).join(' '));
  }
  #isShort(a: Area, bottom: number): boolean {
    const { last, left, right } = this.#o.plan;
    return a.bottom === last && bottom === last && a.left <= right && a.right >= left && a.top < last;
  }

  /** Other places of our sheet that are named by their cells. */
  #places(part: string, text: string, from: number, to: number): void {
    const { plan, index } = this.#o;
    const each = (
      names: string,
      attributeName: string,
      rows: (a: Area) => readonly [number, number],
    ): void => {
      for (const tag of tagsIn(text, names, from, to)) {
        const value = valueIn(tag, attributeName);
        if (value === null) continue;
        const places = placesOf(index, value.text);
        this.#list(
          part,
          value,
          places,
          places.map((x) => rows(x.area)),
        );
      }
    };
    const down = (a: Area): [number, number] => [rowAfter(plan, a.top), rowAfter(plan, a.bottom)];
    const reach = (a: Area): [number, number] =>
      reachAfter(plan, { ...a, isRange: true, isFixed: true }, null);
    each('dimension', 'ref', (a) => {
      const [top, bottom] = down(a);
      return [top, Math.max(bottom, plan.last + plan.count)];
    });
    each('mergeCell|hyperlink', 'ref', down);
    each('protectedRange', 'sqref', down);
    each('ignoredError', 'sqref', (a) => coverAfter(plan, a));
    each('autoFilter|sortState|sortCondition', 'ref', reach);
  }
  /** A link to a place of the workbook. */
  #link(part: string, tag: Tag, sheet: number): void {
    const value = valueIn(tag, 'location');
    if (value === null || !value.text.includes('!')) return;
    this.#formula(part, value, (text) => {
      const sign = text.startsWith('#') ? '#' : '';
      return `${sign}${this.#o.follow.cell(text.slice(sign.length), { sheet, row: 0, column: 0 }, 'a link')}`;
    });
  }

  /** The names of the workbook. */
  names(): void {
    const { main, follow } = this.#o;
    for (const tag of tagsIn(main.text, 'definedName')) {
      if (tag.attributes.endsWith('/')) continue;
      const end = main.text.indexOf('<', tag.head);
      const scope = Number(attribute(tag.attributes, 'localSheetId') ?? 0);
      const name = attribute(tag.attributes, 'name') ?? '';
      this.#formula(main.part, { from: tag.head, to: end, text: main.text.slice(tag.head, end) }, (f) =>
        follow.fixed(f, scope, `the name "${written(name)}"`),
      );
    }
  }

  /** Every table that the file names: its place, where it is on our sheet, and the formulas of its columns. */
  tables(): void {
    const { parts, main, plan, index, follow } = this.#o;
    main.sheets.forEach(({ link }, sheet) => {
      for (const { part } of link === undefined
        ? []
        : parts.links(link.part).filter((l) => l.type === 'table')) {
        const text = parts.text(part);
        const [head] = tagsIn(text, 'table');
        const ref = head === undefined ? null : valueIn(head, 'ref');
        const at = ref === null ? null : areaOf(sheet, ref.text);
        if (head === undefined || ref === null || at === null) continue;
        const totals = Number(attribute(head.attributes, 'totalsRowCount') ?? 0);
        for (const f of bodiesIn(text, 'calculatedColumnFormula', head.head, text.length))
          this.#formula(part, f, (x) => follow.fixed(x, sheet, 'the formula of a column'));
        for (const f of bodiesIn(text, 'totalsRowFormula', head.head, text.length))
          this.#formula(part, f, (x) =>
            follow.cell(x, { sheet, row: at.bottom, column: at.left }, 'a total'),
          );
        if (sheet !== index) continue;
        const isOwn =
          at.top <= plan.last && at.bottom >= plan.last && at.left <= plan.left && at.right >= plan.left;
        if (isOwn && attribute(head.attributes, 'tableType') !== undefined)
          throw needsApp('the table is filled from outside, and rows of ours would go with its next refresh');
        const bottom = !isOwn
          ? rowAfter(plan, at.bottom)
          : plan.isMoved
            ? at.bottom + plan.count
            : Math.max(at.bottom, plan.last + plan.count);
        if (!isOwn && at.top <= plan.last && bottom !== at.bottom)
          throw needsApp(torn(plan, 'another table'));
        this.#set(part, ref, a1(at, [rowAfter(plan, at.top), bottom]));
        for (const tag of tagsIn(text, 'autoFilter|sortState|sortCondition', head.head)) {
          const value = valueIn(tag, 'ref');
          const area = value === null ? null : areaOf(sheet, value.text);
          if (value === null || area === null) continue;
          // What reached to the end of the data in the table does so still.
          const isWhole = isOwn && area.bottom === at.bottom - totals;
          const rows: [number, number] = isWhole
            ? [area.top, bottom - totals]
            : [rowAfter(plan, area.top), rowAfter(plan, area.bottom)];
          this.#set(part, value, a1(area, rows));
        }
      }
    });
  }

  /** Pictures and charts below the new rows go down with the cells on which they stand. */
  drawings(): void {
    const { parts, main, plan, index, put } = this.#o;
    const link = main.sheets[index]?.link;
    if (!plan.isMoved || link === undefined) return;
    for (const { part } of parts.links(link.part).filter((l) => l.type === 'drawing')) {
      const text = parts.text(part);
      const anchor =
        /<(?:[\w.-]+:)?from>[^]*?<(?:[\w.-]+:)?row>(\d+)<[^]*?<\/(?:[\w.-]+:)?from>(?:\s*<(?:[\w.-]+:)?to>[^]*?<(?:[\w.-]+:)?row>(\d+)<)?/g;
      for (const m of text.matchAll(anchor)) {
        if (Number(m[1]) < plan.last) continue;
        const first = m.index + m[0].indexOf('row>') + 4;
        const places = [[first, m[1] ?? '']] as [number, string][];
        if (m[2] !== undefined) places.push([m.index + m[0].length - 1 - m[2].length, m[2]]);
        for (const [from, digits] of places)
          put(part, {
            from,
            to: from + digits.length,
            text: String(Number(digits) + plan.count),
            kind: 'place',
          });
      }
    }
  }

  /** The order in which the app has worked out the formulas. An entry for a cell without one would be a damaged file. */
  chain(added: readonly { row: number; column: number }[]): void {
    const { parts, main, plan, index, put } = this.#o;
    const part = parts.links(main.part).find((l) => l.type === 'calcChain')?.part;
    if (part === undefined) return;
    const text = parts.text(part);
    const [entry] = [...tagsIn(main.text, 'sheet')].slice(index);
    const id = attribute(entry?.attributes ?? '', 'sheetId') ?? '';
    let own = '';
    let end = 0;
    for (const tag of tagsIn(text, 'c')) {
      own = attribute(tag.attributes, 'i') ?? own;
      end = tag.head;
      const value = own === id ? valueIn(tag, 'r') : null;
      const at = value === null ? null : areaOf(index, value.text);
      if (value === null || at === null || rowAfter(plan, at.top) === at.top) continue;
      const next = `${letterOf(at.left)}${rowAfter(plan, at.top)}`;
      put(part, { from: value.from, to: value.to, text: next, kind: 'place' });
    }
    if (end === 0 || !text.slice(0, end).endsWith('/>') || added.length === 0) return;
    const prefix = /<([\w.-]+:)?calcChain/.exec(text)?.[1] ?? '';
    const made = added.map((c) => `<${prefix}c r="${letterOf(c.column)}${c.row}" i="${id}"/>`).join('');
    put(part, { from: end, to: end, text: made, kind: 'row' });
  }
}
export const torn = (plan: RowsPlan, what: string): string =>
  `${whyMoved(plan)}, and ${what} would be torn apart by new rows`;
