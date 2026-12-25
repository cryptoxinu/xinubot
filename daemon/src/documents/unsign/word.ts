import { isBareCaption, isPlaceToSign, isSignedAs, whoIn } from '../pdf/owners-fields.ts';
import { type Letter, type Paragraph, textFlows, textOf } from '../patch/text.ts';
import type { Parts } from '../patch/zip.ts';
import type { Signed } from '../signed.ts';
import type { Found } from './office.ts';
import { type Drawing, drawingsIn } from './pictures.ts';
import { type Asked, askedIn, dayAt, drawnAt, typedAt } from './places.ts';

const HOLDERS = 'AlternateContent|drawing|pict|object';
/** Paragraphs between a signature and its caption or its day. Empty ones hold them apart. */
const NEAR = 3;

type Placed = Paragraph & { text: string; asked: Asked[]; drawings: Drawing[] };
/**
 * The signatures in the text of a Word file: a name typed at a place for one, a picture or a drawing by hand there, and
 * the days beside them. A picture at another place counts only when it is drawn by hand or its name says what it is.
 */
export function signedTexts(parts: Parts, main: string, isSpanish: boolean): Found {
  const found: Found = { standing: [], spans: new Map(), cells: [], texts: [], stuck: null };
  for (const { part, flow } of textFlows(parts, main)) {
    const drawings = drawingsIn(parts.text(part), HOLDERS);
    const all = flow.paragraphs
      .filter((p) => !p.isHeading)
      .map((p): Placed => ({ ...p, text: textOf(p), asked: askedIn(textOf(p)), drawings: [] }))
      .sort((a, b) => a.from - b.from);
    for (const d of drawings) all.findLast((p) => p.from < d.from && p.to > d.to)?.drawings.push(d);
    new Search(part, all, isSpanish, found).run();
  }
  return found;
}

class Search {
  readonly #part: string;
  /** Without the older form of a text box, which repeats the newer one. */
  readonly #all: Placed[];
  readonly #twins: Placed[];
  readonly #isSpanish: boolean;
  readonly #found: Found;
  readonly #taken = new Set<string>();
  readonly #signed: Placed[] = [];

  constructor(part: string, all: Placed[], isSpanish: boolean, found: Found) {
    [this.#part, this.#isSpanish, this.#found] = [part, isSpanish, found];
    this.#all = all.filter((p) => !p.isTwin);
    this.#twins = all.filter((p) => p.isTwin);
  }

  run(): void {
    for (const p of this.#all) {
      if (isSignedAs(p.text))
        this.#text(
          p,
          { value: p.text.trim(), from: indent(p.text) },
          {
            ...{
              as: 'typed',
              part: 'signature',
              at: '',
              text: p.text.trim(),
              who: whoIn(p.text),
              isUnsure: false,
            },
          },
        );
      for (const a of p.asked) this.#at(p, a);
      for (const d of p.drawings) if (d.isInk || d.isNamed) this.#picture(p, d, '', !d.isNamed);
    }
    for (const p of [...this.#signed]) for (const q of this.#beside(p)) this.#day(q, p);
  }

  /** What stands at one caption: behind it, in the same paragraph or cell, or beside it. */
  #at(p: Placed, a: Asked): void {
    const signed = a.value === '' ? null : typedAt(a, this.#isSpanish);
    if (signed !== null) return this.#text(p, a, signed);
    const isCaption = a.isMarked ? isPlaceToSign : isBareCaption;
    if (a.value !== '' || !isCaption(a.caption, this.#isSpanish)) return;
    const isSeen = (places: readonly Placed[]): boolean => {
      const pictures = places.flatMap((q) => q.drawings.map((d) => ({ q, d })));
      for (const { q, d } of pictures) this.#picture(q, d, a.caption, false);
      return pictures.length > 0;
    };
    const { cell } = p;
    if (isSeen(cell === undefined ? [p] : this.#cell(cell, 0, 0))) return;
    const isWhole = a.caption === p.text.trim().replace(/[\s:_.]+$/u, '');
    if (!isWhole) return;
    if (cell === undefined) {
      const at = this.#all.indexOf(p);
      const near = [this.#nextTo(at, -1), this.#nextTo(at, 1)].filter((q) => q !== undefined);
      if (isSeen(near)) return;
      // A name right above `(Signature)`. Above `Signature:` it is printed for whoever is to sign.
      const above = this.#all[at - 1];
      if (!a.isMarked && above !== undefined && above.cell === undefined) this.#name(above, a);
      return;
    }
    const right = this.#cell(cell, 0, 1);
    if (isSeen(right)) return;
    if (right.some((q) => this.#name(q, a))) return;
    if (cell.row === 0) {
      const below = this.#all.filter(
        (q) => q.cell?.table === cell.table && q.cell.column === cell.column && q.cell.row > 0,
      );
      const has = below.map((q) => isSeen([q]) || this.#name(q, a));
      if (has.includes(true)) return;
    }
    const above = this.#cell(cell, -1, 0);
    if (!isSeen(above) && !a.isMarked) above.some((q) => this.#name(q, a));
  }
  /** Takes a name that fills a paragraph as the signature of this caption. */
  #name(q: Placed, { caption, isMarked }: Asked): boolean {
    const value = q.text.trim();
    const signed = typedAt({ caption, value, isMarked }, this.#isSpanish);
    if (signed === null) return false;
    this.#text(q, { value, from: indent(q.text) }, signed);
    return true;
  }

  #cell(c: { table: number; row: number; column: number }, rows: number, columns: number): Placed[] {
    return this.#all.filter(
      ({ cell }) =>
        cell?.table === c.table && cell.row === c.row + rows && cell.column === c.column + columns,
    );
  }
  /** The next paragraph with something in it, outside of tables. */
  #nextTo(at: number, step: 1 | -1): Placed | undefined {
    for (let n = 1; n <= NEAR; n++) {
      const p = this.#all[at + n * step];
      if (p === undefined || p.cell !== undefined) return undefined;
      if (p.text.trim() !== '' || p.drawings.length > 0) return p;
    }
    return undefined;
  }

  /** Where the day of a signature may stand: in its paragraph and those around it, or in its row and those beside it. */
  #beside(p: Placed): Placed[] {
    const { cell } = p;
    if (cell !== undefined)
      return this.#all.filter((q) => q.cell?.table === cell.table && Math.abs(q.cell.row - cell.row) <= 1);
    const at = this.#all.indexOf(p);
    return this.#all.slice(Math.max(0, at - NEAR), at + NEAR + 1).filter((q) => q.cell === undefined);
  }
  #day(q: Placed, signed: Placed): void {
    for (const a of q.asked) {
      const day = a.value === '' ? null : dayAt(a);
      if (day !== null) this.#text(q, a, day);
      if (a.value !== '' || q.cell === undefined) continue;
      for (const r of this.#cell(q.cell, 0, 1)) this.#dayIn(r, a);
    }
    // The column of the days, in the row of the signature.
    if (q !== signed || q.cell === undefined) return;
    const { cell } = q;
    for (const head of this.#all)
      if (head.cell?.table === cell.table && head.cell.row === 0 && cell.row > 0)
        for (const a of head.asked)
          if (a.value === '')
            for (const r of this.#cell(cell, 0, head.cell.column - cell.column)) this.#dayIn(r, a);
  }
  #dayIn(r: Placed, { caption }: Asked): void {
    const value = r.text.trim();
    const day = dayAt({ caption, value });
    if (day !== null) this.#text(r, { value, from: indent(r.text) }, day);
  }

  #text(p: Placed, { value, from }: Pick<Asked, 'value' | 'from'>, signed: Signed): void {
    const key = `${p.from}:${from}`;
    if (this.#taken.has(key)) return;
    this.#taken.add(key);
    const { standing, texts } = this.#found;
    standing.push({ ...signed, name: p.at });
    texts.push({ at: p.at, text: value });
    if (signed.part === 'signature') this.#signed.push(p);
    for (const q of [p, ...this.#twins.filter((t) => t.text === p.text)]) {
      const letters = q.letters.slice(from, from + value.length);
      const closed = q.closed.find((c) => from < c.to && from + value.length > c.from);
      if (closed !== undefined || letters.some((l) => l.from < 0))
        this.#found.stuck ??= `the signature in ${p.at} cannot be taken out here: ${closed?.why ?? 'signs that are no text stand in it'}`;
      for (const { from: a, to } of runsOf(letters)) this.#goes(a, to);
    }
  }
  #picture(p: Placed, d: Drawing, caption: string, isUnsure: boolean): void {
    const key = `d${d.from}`;
    if (this.#taken.has(key)) return;
    this.#taken.add(key);
    this.#found.standing.push(drawnAt(caption, p.at, isUnsure));
    this.#signed.push(p);
    this.#goes(d.from, d.to);
  }
  #goes(from: number, to: number): void {
    const { spans } = this.#found;
    spans.set(this.#part, [...(spans.get(this.#part) ?? []), { from, to }]);
  }
}

const indent = (text: string): number => text.length - text.trimStart().length;
/** The bytes of these letters, one place for each text element that they stand in. */
function runsOf(letters: readonly Letter[]): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  letters.forEach((l, i) => {
    const last = out.at(-1);
    if (last !== undefined && letters[i - 1]?.node === l.node) last.to = l.to;
    else out.push({ from: l.from, to: l.to });
  });
  return out;
}
