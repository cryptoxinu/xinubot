import { type Letter, type Paragraph, type PartFlow, textOf } from '../patch/text.ts';
import type { Parts } from '../patch/zip.ts';
import type { Signed } from '../signed.ts';
import {
  type Kind,
  captionOf,
  isDayOfSigning,
  isEnd,
  isNameNear,
  isParty,
  judge,
  marksIn,
} from '../signing.ts';
import type { Found } from './office.ts';
import { type Drawing, drawingsIn } from './pictures.ts';
import {
  type Asked,
  askedIn,
  behind,
  dayAt,
  drawnAt,
  isLabel,
  nameIn,
  ofCell,
  ofMark,
  typedBy,
} from './places.ts';

const HOLDERS = 'AlternateContent|drawing|pict|object';
/** Paragraphs between a signature and its caption or its day. Empty ones hold them apart. */
const NEAR = 3;
/** A picture above a name in print is a signature only near the end of a letter. Further up it shows somebody. */
const AT_THE_END = 8;
/** A line that says what belongs beside it is short. */
const LONGEST = 80;
/** A caption without a colon is no sentence. */
const MOST_WORDS = 5;
const NOTHING = { value: '', from: 0 };

type Placed = Paragraph & { text: string; asked: Asked[]; drawings: Drawing[]; spot: string };
type Piece = Pick<Asked, 'value' | 'from'>;
type Cell = NonNullable<Paragraph['cell']>;
/**
 * The signatures in the text of a Word file: a name typed at a place for one or behind `/s/`, a picture there, and the days
 * beside them. What may be one and may be something else is told and stays where it is.
 */
export function signedTexts(
  parts: Parts,
  flows: readonly PartFlow[],
  { main, isSpanish }: { main: string; isSpanish: boolean },
): Found {
  const found: Found = {
    ...{ standing: [], doubts: [], left: [], spans: new Map(), cells: [], texts: [], stuck: null },
  };
  for (const { part, flow } of flows) {
    const drawings = drawingsIn(parts.text(part), HOLDERS);
    const all = flow.paragraphs
      .map((p, i): Placed => {
        const text = textOf(p);
        const asked = p.isHeading ? [] : askedIn(text, isSpanish);
        return { ...p, text, asked, drawings: [], spot: `${part} ${i}` };
      })
      // A heading is no caption. What says of itself that it is a signature is one there too.
      .filter((p) => !p.isHeading || marksIn(p.text).some((m) => m.is === 'signed'))
      .sort((a, b) => a.from - b.from);
    for (const d of drawings) all.findLast((p) => p.from < d.from && p.to > d.to)?.drawings.push(d);
    new Search(part, all, { isSpanish, isMain: part === main }, found).run();
  }
  return found;
}

class Search {
  readonly #part: string;
  /** Without the older form of a text box, which repeats the newer one. */
  readonly #all: Placed[];
  readonly #twins: Placed[];
  readonly #isSpanish: boolean;
  readonly #isMain: boolean;
  readonly #found: Found;
  /** What goes from each paragraph, and the drawings that go. */
  readonly #taken = new Map<Placed, { from: number; to: number }[]>();
  readonly #drawn = new Set<Drawing>();
  readonly #signed: Placed[] = [];
  /** The paragraphs whose day goes. */
  readonly #dayed = new Set<Placed>();
  readonly #doubts: { p: Placed; at: string; piece: Piece; drawing?: Drawing }[] = [];

  constructor(part: string, all: Placed[], o: { isSpanish: boolean; isMain: boolean }, found: Found) {
    [this.#part, this.#isSpanish, this.#isMain, this.#found] = [part, o.isSpanish, o.isMain, found];
    this.#all = all.filter((p) => !p.isTwin);
    this.#twins = all.filter((p) => p.isTwin);
  }

  run(): void {
    for (const p of this.#all) {
      const marks = marksIn(p.text);
      for (const m of marks) {
        if (m.is !== 'signed') this.#doubt(p, '', { value: m.text, from: m.from });
        else {
          this.#text(p, { value: m.text, from: m.from }, ofMark(m));
          if (m.day !== undefined)
            this.#text(
              p,
              { value: m.day.text, from: m.day.from },
              { ...typedBy('', m.day.text, null), part: 'date' },
            );
        }
      }
      for (const a of p.asked) {
        const to = a.from + Math.max(1, a.value.length);
        const own = marks.filter((m) => m.from < to && a.from - a.caption.length < m.to);
        if (own.length === 0) this.#at(p, a);
        else if (a.value !== '' && this.#isGone(p, a))
          this.#empty(p, { ...a, value: '' }, p.text.slice(0, a.from));
      }
    }
    for (const p of this.#all)
      for (const d of p.drawings)
        if (!this.#drawn.has(d) && this.#mayBeSignature(p, d)) this.#doubt(p, '', NOTHING, d);
    for (const p of [...this.#signed]) this.#days(p);
    this.#tell();
  }

  /** What stands behind one caption, and where nothing is left there, what stands around it. */
  #at(p: Placed, a: Asked): void {
    if (captionOf(a.caption, this.#isSpanish) === null) return;
    if (a.value === '') return this.#empty(p, a, p.text);
    const is = behind(a, this.#isSpanish);
    if (is === 'signed') this.#name(p, a, a.caption);
    else if (is !== null) this.#doubt(p, a.caption, a);
    // The caption stands empty in the copy, so a picture at it is judged as it will be then.
    if (is === 'signed' && this.#isGone(p, a)) this.#empty(p, { ...a, value: '' }, p.text.slice(0, a.from));
  }
  /** Whether all that stands behind the caption goes. */
  #isGone(p: Placed, { from, value }: Piece): boolean {
    return this.#taken.get(p)?.some((x) => x.from <= from && x.to >= from + value.length) === true;
  }
  /** What stands at a caption with nothing behind it. `text`: what is left in its paragraph. */
  #empty(p: Placed, a: Asked, text: string): void {
    const kind = captionOf(a.caption, this.#isSpanish);
    if (kind === null) return;
    const isWhole = a.caption === text.trim().replace(/[\s:_.\u2026]+$/u, '');
    /** Pictures at a place for them. Above a caption with a line of its own stands something else. */
    const isShort = a.mark !== null || a.caption.split(/\s+/).length <= MOST_WORDS;
    const isSeen = (places: readonly Placed[], isIts: boolean): boolean => {
      const pictures = places.flatMap((q) => q.drawings.map((d) => ({ q, d })));
      const isBefore = (d: Drawing): boolean => a.isEmptyLine && d.from < (p.letters[0]?.from ?? 0);
      for (const { q, d } of pictures)
        if (
          isIts &&
          isShort &&
          kind !== 'weak' &&
          !d.isOther &&
          (q === p ? !isBefore(d) : q.text.trim() === '')
        )
          this.#picture(q, d, a.caption);
        else this.#doubt(q, a.caption, NOTHING, d);
      return pictures.length > 0;
    };
    if (isSeen([p], true)) return;
    if (!isWhole || !isShort) return;
    const boxes = this.#all.filter((q) => q !== p && q.from > p.from && q.to < p.to);
    if (boxes.some((q) => this.#near(q, a))) return;
    if (p.cell === undefined) this.#aroundLine(p, a, isSeen);
    else this.#aroundCell(p.cell, a, kind, isSeen);
  }
  #aroundLine(p: Placed, a: Asked, isSeen: (places: readonly Placed[], isIts: boolean) => boolean): void {
    const at = this.#all.indexOf(p);
    const [above, below] = [this.#nextTo(at, -1), this.#nextTo(at, 1)];
    const isBare = a.mark === null;
    // `____________` above `Signature of tenant`: the line is there to sign on.
    const isLineAbove = above !== undefined && isLine(above.text);
    if (isBare && isLineAbove) {
      const over = this.#nextTo(this.#all.indexOf(above), -1);
      if (above.drawings.length > 0 ? isSeen([above], true) : over !== undefined && isSeen([over], true))
        return;
      if (over !== undefined) this.#near(over, a);
      return;
    }
    if (above !== undefined && isSeen([above], isBare)) return;
    if (below !== undefined && !a.isEmptyLine && isSeen([below], true)) return;
    // Above `Signature:` a name is printed for whoever is to sign, and so it is below an empty line.
    if (isBare && above !== undefined && this.#near(above, a)) return;
    if (!a.isEmptyLine && below !== undefined) this.#near(below, a);
  }
  #aroundCell(
    cell: Cell,
    a: Asked,
    kind: Kind,
    isSeen: (places: readonly Placed[], isIts: boolean) => boolean,
  ): void {
    const [right, below, above] = [this.#cell(cell, 0, 1), this.#cell(cell, 1, 0), this.#cell(cell, -1, 0)];
    const isBare = a.mark === null;
    let isSigned = false;
    // The name of a column: what stands beside it is the name of the next one.
    const isHead =
      isBare && below.some((q) => q.text.trim() !== '' && !this.#asksIn(q)) && right.some(hasSomething);
    if (isHead) right.some((q) => this.#near(q, a));
    else {
      if (isSeen(right, true)) return;
      const beside = right.filter((q) => q.text.trim() !== '');
      for (const q of a.isEmptyLine ? [] : beside) {
        if (marksIn(q.text).length > 0) return;
        const is = judge(q.text, ofCell(a.caption) ? 'weak' : kind, 'beside');
        if (is === 'signed') this.#name(q, whole(q.text), a.caption);
        else if (is !== null) return this.#doubt(q, a.caption, whole(q.text));
        isSigned ||= is === 'signed';
      }
    }
    if (isSeen(above, isBare)) return;
    if (a.isEmptyLine) return;
    const column =
      cell.row > 0
        ? below
        : this.#all.filter(
            (q) => q.cell?.table === cell.table && q.cell.column === cell.column && q.cell.row > 0,
          );
    const has = column.map((q) => isSeen([q], true) || (!isSigned && this.#near(q, a)));
    if (!has.includes(true) && isBare && !isSigned) for (const q of above) this.#near(q, a);
  }
  /** Whether a picture that stands at no caption may be a signature: by its name, or by what stands around it. */
  #mayBeSignature(p: Placed, d: Drawing): boolean {
    if (d.isInk || d.isNamed) return true;
    if (d.isOther) return false;
    const { cell } = p;
    if (isParty(p.text) || isEnd(p.text)) return true;
    if (cell !== undefined)
      return [this.#cell(cell, 1, 0), this.#cell(cell, 0, -1)].flat().some((q) => isParty(q.text));
    const at = this.#all.indexOf(p);
    const [above, below] = [this.#nextTo(at, -1, true), this.#nextTo(at, 1, true)];
    if ((above !== undefined && isEnd(above.text)) || (below !== undefined && isParty(below.text)))
      return true;
    const after = this.#all.slice(at + 1).filter((q) => q.text.trim() !== '');
    return this.#isMain && after.length <= AT_THE_END && below !== undefined && isNameNear(below.text);
  }

  #cell(c: Cell, rows: number, columns: number): Placed[] {
    return this.#all.filter(
      ({ cell }) =>
        cell?.table === c.table && cell.row === c.row + rows && cell.column === c.column + columns,
    );
  }
  /** Whether it says itself what belongs beside it. */
  #asksIn(q: Placed): boolean {
    return q.asked.some(
      (a) => a.mark !== null || captionOf(a.caption, this.#isSpanish) !== null || isLabel(a.caption),
    );
  }
  /** The next paragraph with something in it. `isAnywhere`: also where a table begins. */
  #nextTo(at: number, step: 1 | -1, isAnywhere = false): Placed | undefined {
    for (let n = 1; n <= NEAR; n++) {
      const p = this.#all[at + n * step];
      if (p === undefined || (p.cell !== undefined && !isAnywhere)) return undefined;
      if (hasSomething(p)) return p;
    }
    return undefined;
  }

  /** The days of a signature: in its own line, else in the nearest one below it, else in the one above it. */
  #days(p: Placed): void {
    const { cell } = p;
    if (cell !== undefined) {
      const rows = [0, 1, -1].map((n) =>
        this.#all.filter((q) => q.cell?.table === cell.table && q.cell.row === cell.row + n),
      );
      const before = this.#all.filter((q) => q.cell?.table === cell.table && q.cell.row === cell.row - 2);
      const [own = [], below = [], above = []] = rows;
      const isOther = (all: readonly Placed[]): boolean => all.some((q) => this.#isCaption(q));
      const isFound =
        this.#dayed.has(p) ||
        this.#dayInRow(own, cell) ||
        (!isOther(below) && this.#dayInRow(below, cell)) ||
        // Above it the day may be that of whoever has signed further up.
        (!isOther(before) && !isOther(above) && this.#dayInRow(above, cell));
      if (!isFound) this.#leftIn([...below, ...above]);
      return;
    }
    if (this.#dayIn(p)) return;
    const at = this.#all.indexOf(p);
    const walk = (step: 1 | -1): Placed[] => {
      const out: Placed[] = [];
      for (let n = 1; n <= NEAR; n++) {
        const q = this.#all[at + n * step];
        if (q === undefined || q.cell !== undefined) break;
        if (q.text.trim() === '') continue;
        if (this.#isCaption(q) && !this.#isOf(q, p)) break;
        out.push(q);
        if (q.text.length > LONGEST) break;
      }
      return out;
    };
    const [below, above] = [walk(1), walk(-1)];
    const isShort = (all: readonly Placed[], q: Placed): boolean =>
      all.slice(0, all.indexOf(q) + 1).every((x) => x.text.length <= LONGEST);
    if (below.some((q) => isShort(below, q) && this.#dayIn(q))) return;
    const [day] = above.filter((q) => isShort(above, q) && q.asked.some((a) => dayAt(a) !== null));
    if (day !== undefined) {
      const next = this.#nextTo(this.#all.indexOf(day), -1);
      if ((next === undefined || !this.#isCaption(next)) && this.#dayIn(day)) return;
    }
    this.#leftIn([...below, ...above]);
  }
  #isCaption(q: Placed): boolean {
    return q.asked.some((a) => captionOf(a.caption, this.#isSpanish) !== null) || marksIn(q.text).length > 0;
  }
  /** `(Signature)` right below the name that stands for it. */
  #isOf(q: Placed, p: Placed): boolean {
    return q.asked.every((a) => a.value === '') && p.asked.every((a) => a.mark === null);
  }
  #dayIn(q: Placed): boolean {
    let [isFound, isIts] = [this.#dayed.has(q), true];
    for (const a of q.asked) {
      // In a line with several captions each day belongs to the one before it.
      if (captionOf(a.caption, this.#isSpanish) !== null) isIts = this.#isTaken(q, a);
      const day = a.value === '' ? null : dayAt(a);
      if (day === null || !isIts) continue;
      this.#text(q, { value: a.value.slice(day.from, day.to), from: a.from + day.from }, day.signed);
      isFound = true;
    }
    return isFound;
  }
  /** `own`: the cell of the signature. Of several days in a row the one goes whose caption stands nearest to it. */
  #dayInRow(row: readonly Placed[], { table, row: line, column }: Cell): boolean {
    const beside = (r: Placed, caption: string): boolean => {
      const day = dayAt({ caption, value: r.text });
      if (day !== null) this.#text(r, { value: r.text.slice(day.from, day.to), from: day.from }, day.signed);
      return day !== null;
    };
    const captions = row
      .flatMap((q) => q.asked.map((a) => ({ q, a })))
      .filter(({ a }) => isDayOfSigning(a.caption))
      .sort((x, y) => farFrom(x.q, column) - farFrom(y.q, column));
    const [first] = captions;
    if (first !== undefined) {
      const { q, a } = first;
      if (a.value !== '') return this.#dayIn(q);
      if (q.cell !== undefined && this.#cell(q.cell, 0, 1).some((r) => beside(r, a.caption))) return true;
    }
    if (line === 0 || row[0]?.cell?.row !== line) return false;
    // The column of the days, in the row of the signature.
    return this.#all.some(
      (head) =>
        head.cell?.table === table &&
        head.cell.row === 0 &&
        head.asked.some(
          (a) =>
            a.value === '' &&
            this.#cell({ table, row: line, column: head.cell?.column ?? 0 }, 0, 0).some((r) =>
              beside(r, a.caption),
            ),
        ),
    );
  }
  /** Days near a signature that may be others, so they stay, and the answer names them. */
  #leftIn(all: readonly Placed[]): void {
    for (const q of all)
      for (const a of q.asked) {
        const day = dayAt({ caption: 'Date', value: a.value });
        if (day !== null && !this.#isTaken(q, a)) this.#found.left.push(`"${day.signed.text}" in ${q.at}`);
      }
  }

  #isTaken(p: Placed, { value, from }: Piece): boolean {
    return this.#taken.get(p)?.some((x) => x.from < from + Math.max(1, value.length) && from < x.to) === true;
  }
  /** A name that stands alone near a caption, which may be printed there as well. */
  #near(q: Placed, a: Asked): boolean {
    if (this.#taken.has(q)) return true;
    if (marksIn(q.text).length > 0) return true;
    if (q.asked.some((x) => x.mark !== null) || !isNameNear(q.text)) return false;
    this.#doubt(q, a.caption, whole(q.text));
    return true;
  }
  #doubt(p: Placed, at: string, { value, from }: Piece, drawing?: Drawing): void {
    const piece = { value: value.trim(), from };
    this.#doubts.push({ p, at, piece, ...(drawing === undefined ? {} : { drawing }) });
  }
  /** What is in doubt at one caption may be sure at another, and each thing is told once. */
  #tell(): void {
    const told = new Set<unknown>();
    for (const { p, at, piece, drawing } of this.#doubts) {
      const what = drawing ?? `${p.from} ${piece.from}`;
      if (told.has(what) || (drawing === undefined ? this.#isTaken(p, piece) : this.#drawn.has(drawing)))
        continue;
      told.add(what);
      this.#found.doubts.push({
        place: p.at,
        at,
        text: piece.value,
        why: drawing === undefined ? 'letters' : 'drawn',
      });
    }
  }

  /** Takes the name that stands there. What follows it says what somebody is, and stays. */
  #name(p: Placed, { value, from }: Piece, caption: string): void {
    const { to, who, day } = nameIn(value);
    this.#text(p, { value: value.slice(0, to), from }, typedBy(caption, value.slice(0, to), who));
    if (day === null) return;
    const text = value.slice(day.from, day.to);
    this.#text(p, { value: text, from: from + day.from }, { ...typedBy(caption, text, null), part: 'date' });
  }
  #text(p: Placed, { value, from }: Piece, signed: Signed): void {
    const to = from + value.length;
    const own = this.#taken.get(p) ?? [];
    if (own.some((x) => x.from < to && from < x.to)) return;
    this.#taken.set(p, [...own, { from, to }]);
    const { standing, texts } = this.#found;
    standing.push({ ...signed, name: p.at, spot: p.spot });
    texts.push({ at: p.at, text: value });
    if (signed.part === 'date') this.#dayed.add(p);
    else if (!this.#signed.includes(p)) this.#signed.push(p);
    for (const q of [p, ...this.#twins.filter((t) => t.text === p.text)]) {
      const letters = q.letters.slice(from, to);
      const closed = q.closed.find((c) => from < c.to && to > c.from);
      if (closed !== undefined || letters.some((l) => l.from < 0))
        this.#found.stuck ??= `the signature in ${p.at} cannot be taken out here: ${closed?.why ?? 'signs that are no text stand in it'}`;
      for (const { from: a, to: b } of runsOf(letters)) this.#goes(a, b);
    }
  }
  #picture(p: Placed, d: Drawing, caption: string): void {
    if (this.#drawn.has(d)) return;
    this.#drawn.add(d);
    this.#found.standing.push(drawnAt(caption, p.at));
    if (!this.#signed.includes(p)) this.#signed.push(p);
    this.#goes(d.from, d.to);
  }
  #goes(from: number, to: number): void {
    const { spans } = this.#found;
    spans.set(this.#part, [...(spans.get(this.#part) ?? []), { from, to }]);
  }
}

const farFrom = (q: Placed, column: number): number => Math.abs((q.cell?.column ?? 0) - column);
const hasSomething = (p: Placed): boolean => p.text.trim() !== '' || p.drawings.length > 0;
const isLine = (text: string): boolean => /^\s*[_.\u2026]{3,}[\s_.\u2026]*$/u.test(text);
const whole = (text: string): Piece => {
  const from = text.length - text.trimStart().length;
  return { value: text.trim(), from };
};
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
