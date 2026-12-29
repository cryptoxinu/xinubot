import type { Labels } from '@xinu/proto';
import { noticeThread, putNotice } from '../engine/health.ts';
import { isClosedSpace } from '../engine/registry.ts';
import { type Reader, findRun, meta } from '../engine/rows.ts';
import { onQuestion, putQuestion } from '../gateway/asked.ts';
import type { Clock } from '../ports.ts';
import type { EventRow, Store, Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { NONE } from '../tools/labels.ts';
import { FILLED } from '../tools/tracker/index.ts';
import type { Trackers } from '../trackers/module.ts';
import { collectionsIn, findCollection, findRow, liveRows, revisionsOf } from '../trackers/rows.ts';
import {
  type Collection,
  type Evidence,
  type RowOf,
  type Values,
  isEmpty,
  textOf,
} from '../trackers/types.ts';
import { sameKey, shown } from '../trackers/values.ts';
import {
  BANK_AMOUNT,
  MAYBE,
  OF_CODE,
  OTHERS,
  type Pair,
  bankOf,
  bankRefs,
  isOfBank,
  isShell,
  isSaidAlone,
  othersOf,
  samePayments,
  togetherAs,
  typeOfCode,
} from './views/same.ts';
import { TRANSACTIONS } from './views/trackers.ts';

/** The questions that wait, by the id of their card. It holds ids alone, and a purge finds the cards by them. */
export const ASKED = 'money_asked';
interface Asked {
  space: string;
  said: string;
  /** The rows of the bank among which the owner chooses. */
  lines: string[];
  /** Which of them are one payment only together, as places in `lines`. Without it each of them stands for itself. */
  groups?: number[][];
  /** Which group each answer means. */
  options: number[];
}
type AllAsked = Record<string, Asked>;

const NONE_OF_THEM = 'None of them';
/** More questions than this at once are a list to work through. The other rows keep their mark and wait. */
const MOST_ASKED = 5;
const MOST_LINES = 5;
const MOST_TEXT = 80;

const short = (text: string): string => (text.length <= MOST_TEXT ? text : `${text.slice(0, MOST_TEXT)}…`);
const nameOf = (x: Values, field = 'text'): string => short(textOf(x[field])) || 'a payment';
const amountOf = (x: Values): string => shown(x['amount']);
const refOf = (x: RowOf): string => textOf(x.data['ref']);
/** Lines as the marks of a row name them. */
const nameOfAll = (lines: readonly RowOf[]): string => togetherAs(lines.map(refOf));
/** What the owner chooses between: the ids of rows, as they stand in one question. */
const groupsOf = (a: Asked): string[][] =>
  (a.groups ?? a.lines.map((_, i) => [i])).map((g) => g.flatMap((i) => a.lines[i] ?? []));

/** Of lines that are one payment only together, none may be missing. */
const linesIn = (r: Reader, a: Asked): (RowOf[] | null)[] =>
  groupsOf(a).map((ids) => {
    const lines = ids.flatMap((id) => alive(r, id) ?? []);
    return lines.length < ids.length ? null : lines;
  });

const MONEY_PAIR = 'money_pair';
/** In `wire`. `Payments` closes it with each change of the rows; a late answer hears here why it joins nothing. */
export function onMoneyPair(): void {
  onQuestion(MONEY_PAIR, {
    over: (r, { cardId, answer }) => {
      const a = asked(r)[cardId];
      if (a === undefined || answer === NONE_OF_THEM) return null;
      const said = alive(r, a.said);
      if (said === null || !isSaidAlone(said.data))
        return 'That payment has changed since, so nothing was joined.';
      const groups = linesIn(r, a);
      const { options = [] } = JSON.parse(
        String(r.prepare('SELECT body FROM cards WHERE id = ?').get([cardId])?.['body'] ?? '{}'),
      ) as { options?: string[] };
      const at = answer === undefined ? undefined : a.options[options.indexOf(answer)];
      const isThere = at === undefined ? groups.some((g) => g !== null) : groups[at] != null;
      return isThere ? null : 'That line of your bank is not there any more, so nothing was joined.';
    },
  });
}

/**
 * One payment is one row, also when the owner said it and a file of the bank has it (R-507). After each change of the
 * payments, and at a start, code looks for such pairs: a sure one becomes one row, with an Undo; for the others the owner
 * is asked, and until then the row has a mark, so that no sum counts it twice in silence.
 */
export class Payments {
  readonly #p: { store: () => Store; clock: Clock; trackers: () => Trackers };
  #isBusy = false;
  constructor(p: { store: () => Store; clock: Clock; trackers: () => Trackers }) {
    this.#p = p;
  }

  /** After a commit. */
  saw(events: readonly EventRow[]): void {
    if (this.#isBusy || !events.some((e) => this.#isAbout(e))) return;
    this.settle();
  }
  #isAbout(e: EventRow): boolean {
    const p = e.payload as { collection?: string; card?: { id: string; kind: string; state: string } };
    if (e.type === 'purge.applied') return true;
    if (e.type === 'record.changed') return p.collection === TRANSACTIONS;
    if (e.type !== 'card.updated' || p.card?.kind !== 'question' || p.card.state === 'open') return false;
    const { id } = p.card;
    return this.#p.store().readTx((r) => Object.hasOwn(asked(r), id));
  }

  settle(): void {
    this.#isBusy = true;
    try {
      this.#p.store().tx((t) => {
        const all = asked(t);
        const left: AllAsked = {};
        for (const [cardId, a] of Object.entries(all)) if (!this.#isAnswered(t, cardId, a)) left[cardId] = a;
        for (const c of collectionsIn(t))
          if (c.slug === TRANSACTIONS && !isClosedSpace(c.space) && hasFields(c)) this.#inSpace(t, c, left);
        if (JSON.stringify(left) !== JSON.stringify(all)) keep(t, left, this.#p.clock.now());
      });
    } finally {
      this.#isBusy = false;
    }
  }

  /** The owner took back what was joined: they are two payments, and nobody asks again. */
  undone(t: Tx, changeId: string): void {
    const rows = t
      .prepare(
        `SELECT DISTINCT h.record_id AS id, h.after ->> '$.bank_ref' AS ref FROM record_history h
           JOIN records r ON r.id = h.record_id
         WHERE h.change_id = ? AND r.collection = ? AND h.undone_by IS NOT NULL
           AND h.after ->> '$.bank_ref' IS NOT NULL`,
      )
      .all([changeId, TRANSACTIONS]);
    for (const { id, ref } of rows) {
      const row = findRow(t, String(id));
      if (row !== null && row.deletedAt === null)
        this.#apart(t, row, [togetherAs(bankRefs({ bank_ref: String(ref) }))]);
    }
  }

  /** True: this question is over. */
  #isAnswered(t: Tx, cardId: string, a: Asked): boolean {
    const card = t
      .prepare(
        `SELECT c.state, c.body, d.is_owners, d.disowned_at, c.resolved_by FROM cards c
           LEFT JOIN devices d ON d.id = c.resolved_by WHERE c.id = ?`,
      )
      .get([cardId]);
    // A closed space rests as it is.
    if (isClosedSpace(a.space)) return false;
    const said = alive(t, a.said);
    const groups = linesIn(t, a);
    if (said === null || !isSaidAlone(said.data) || groups.every((g) => g === null)) {
      if (card?.['state'] === 'open') t.updateCard(cardId, { state: 'superseded' });
      return true;
    }
    if (card?.['state'] !== 'resolved') return card === undefined;
    // What a device in question answers waits until the owner has said whose it is.
    if (card['is_owners'] === 0) return card['disowned_at'] !== null;
    const { answer = '', options = [] } = JSON.parse(String(card['body'])) as {
      answer?: string;
      options?: string[];
    };
    const at = a.options[options.indexOf(answer)];
    const lines = at === undefined ? undefined : groups[at];
    if (lines == null) {
      if (answer === NONE_OF_THEM)
        this.#apart(
          t,
          said,
          groups.flatMap((g) => (g === null ? [] : [nameOfAll(g)])),
        );
      return true;
    }
    this.#join(t, [{ said, lines }]);
    return true;
  }

  #inSpace(t: Tx, c: Collection, left: AllAsked): void {
    if (liveRows(t, c).some((x) => isShell(x.data))) this.#tidy(t, c);
    const rows = liveRows(t, c);
    this.#splitAgain(t, c, rows);
    const said = rows.filter((x) => isSaidAlone(x.data));
    const { sure, open: all } = samePayments(
      said,
      rows.filter((x) => isOfBank(x.data)),
    );
    // A tracker without the place for what the bank booked cannot keep it, so nobody is asked about that.
    const canKeep = hasField(c, BANK_AMOUNT);
    const open = all.map((o) => ({
      said: o.said,
      meant: canKeep ? o.meant : o.meant.filter((g) => !isAbroad(o.said, g)),
    }));
    // What the owner has written into a line of the bank is not taken away by code.
    const [clear, theirs] = [
      sure.filter((p) => !p.lines.some(isTheirs)),
      sure.filter((p) => p.lines.some(isTheirs)),
    ];
    if (clear.length > 0) this.#join(t, clear);
    const doubted = new Map<string, readonly (readonly RowOf[])[]>([
      ...open.map((o) => [o.said.id, o.meant] as const),
      ...theirs.map((p) => [p.said.id, [p.lines]] as const),
    ]);
    const joined = new Set(clear.map((p) => p.said.id));
    for (const x of said) {
      if (joined.has(x.id)) continue;
      const meant = doubted.get(x.id) ?? [];
      const [lines, refs] = [once(meant), meant.map(nameOfAll).join('\n')];
      if (textOf(x.data[MAYBE]) !== refs)
        this.#write(t, x, { [MAYBE]: refs === '' ? null : refs }, { labels: labelsOf(lines), from: lines });
    }
    const waiting = Object.values(left);
    let isRoom = MOST_ASKED - Object.keys(left).filter((id) => stateOf(t, id) === 'open').length;
    for (const x of said) {
      const meant = joined.has(x.id) ? [] : (doubted.get(x.id) ?? []).slice(0, MOST_LINES);
      const known = waiting.filter((a) => a.said === x.id).flatMap((a) => groupsOf(a).map(keyOf));
      // Nothing is left to choose from, as after a change of its day or its account.
      if (meant.length === 0) this.#close(t, x.id, left);
      if (isRoom <= 0 || meant.every((g) => known.includes(keyOf(g.map((l) => l.id))))) continue;
      const cardId = this.#ask(t, x, meant, left);
      if (cardId === null) return;
      isRoom--;
    }
  }

  /** Of a payment whose words were deleted, the lines of the bank stand for themselves again. */
  #tidy(t: Tx, c: Collection): void {
    const writer = this.#p.trackers().sheet;
    const change = writer.newChange();
    for (const { id, data, labels } of liveRows(t, c)) {
      if (!isShell(data)) continue;
      const lines = bankRefs(data).flatMap((ref) => removedLine(t, c, ref) ?? []);
      writer.remove(t, c, { recordId: id, changeId: change, labels, evidence: [] });
      for (const line of lines) writer.back(t, line, change);
    }
  }

  /** A line of the bank that the owner has brought back by hand is a payment of its own, and so are those beside it. */
  #splitAgain(t: Tx, c: Collection, rows: readonly RowOf[]): void {
    const lines = rows.filter((x) => isOfBank(x.data));
    const writer = this.#p.trackers().sheet;
    for (const x of rows.filter((y) => !isEmpty(y.data['bank_ref']) && !isOfBank(y.data))) {
      const refs = bankRefs(x.data);
      const isBack = (ref: string): boolean =>
        lines.some((l) => sameKey(l.data['ref'], ref) && sameKey(l.data['account'], x.data['account']));
      const away = refs.filter((ref) => !isBack(ref));
      if (away.length === refs.length) continue;
      const change = writer.newChange();
      for (const id of away.flatMap((ref) => removedLine(t, c, ref) ?? [])) writer.back(t, id, change);
      this.#apart(t, x, [togetherAs(refs)]);
    }
  }

  #close(t: Tx, said: string, left: AllAsked): void {
    for (const [cardId, a] of Object.entries(left)) {
      if (a.said !== said) continue;
      if (stateOf(t, cardId) === 'open') t.updateCard(cardId, { state: 'superseded' });
      delete left[cardId];
    }
  }
  #ask(t: Tx, said: RowOf, meant: readonly (readonly RowOf[])[], left: AllAsked): string | null {
    const threadId = threadOf(t, said);
    if (threadId === null) return null;
    // Two lines that read the same are one answer: which of them it is makes no difference.
    const options = new Map<string, number>();
    const isPlain = meant.every((g) => g.length === 1 && !isAbroad(said, g));
    meant.forEach((g, i) => {
      const text = g.map((l) => inWords(l, isPlain)).join(' + ');
      if (!options.has(text)) options.set(text, i);
    });
    const lines = once(meant);
    this.#close(t, said.id, left);
    const cardId = putQuestion(t, {
      ...{ kind: MONEY_PAIR, asks: said.id, threadId, labels: privateIn(said.space, [said, ...lines]) },
      prompt: `You told me of ${nameOf(said.data)}, ${amountOf(said.data)}, on ${textOf(said.data['date'])}. ${isPlain ? 'Which line of your bank is it?' : 'Which of these at your bank is it?'}`,
      options: [...options.keys(), NONE_OF_THEM],
    });
    left[cardId] = {
      ...{ space: said.space, said: said.id, lines: lines.map((l) => l.id) },
      groups: meant.map((g) => g.map((l) => lines.indexOf(l))),
      options: [...options.values()],
    };
    return cardId;
  }

  /** The rows of one payment become the one of the owner, which has the lines of the bank beside their words. */
  #join(t: Tx, pairs: readonly Pair<RowOf>[]): void {
    const writer = this.#p.trackers().sheet;
    const change = writer.newChange();
    for (const { said, lines } of pairs) {
      const { account = null } = lines[0]?.data ?? {};
      const values = {
        ...bankOf(
          lines.map((l) => l.data),
          said.data,
        ),
        ...(isEmpty(said.data['account']) ? { account } : {}),
        [MAYBE]: null,
      };
      this.#write(t, said, values, { labels: labelsOf(lines), from: lines, change });
      const c = findCollection(t, said.space, said.collection);
      if (c === null) continue;
      for (const line of lines)
        writer.remove(t, c, {
          ...{ recordId: line.id, changeId: change, labels: line.labels },
          evidence: evidenceOf(t, [line]),
        });
    }
    const [first] = pairs;
    const [line] = first?.lines ?? [];
    if (first === undefined || line === undefined) return;
    const { said } = first;
    const text =
      pairs.length === 1
        ? joinedAs(first)
        : `${pairs.length} payments that you had told me are in the file of your bank too. Each is one row now.`;
    const threadId = threadOf(t, line) ?? threadOf(t, said);
    if (threadId === null) return;
    const card = putNotice(t, {
      ...{ code: FILLED, text, actions: ['undo', 'ack'], threadId },
      labels: privateIn(
        said.space,
        pairs.flatMap((p) => [p.said, ...p.lines]),
      ),
    });
    if (card !== null) writer.rename(t, change, card);
  }

  #apart(t: Tx, said: RowOf, refs: readonly string[]): void {
    const others = [...new Set([...othersOf(said.data), ...refs])].join('\n');
    const bank = isEmpty(said.data['bank_ref'])
      ? {}
      : {
          ...{ bank_ref: null, bank_text: null, bank_date: null },
          ...(isEmpty(said.data[BANK_AMOUNT]) ? {} : { [BANK_AMOUNT]: null }),
        };
    this.#write(t, said, { ...bank, [OTHERS]: others, [MAYBE]: null }, { labels: said.labels, from: [said] });
  }

  #write(
    t: Tx,
    row: RowOf,
    values: Values,
    w: { labels: Labels; from: readonly RowOf[]; change?: string },
  ): void {
    const now = this.#p.clock.now();
    const found = evidenceOf(t, w.from);
    const own: Evidence = { kind: 'text', ref: row.id, digest: '', observedAt: now };
    this.#p.trackers().sheet.note(t, {
      ...{ space: row.space, collection: row.collection, key: {}, recordId: row.id, values },
      ...{ labels: w.labels, evidence: found.length > 0 ? found : [own] },
      ...(w.change === undefined ? {} : { changeId: w.change }),
    });
  }
}

/** Whether a field of code is there and holds what code writes: the owner may have one of that name for something else. */
const hasField = (c: Collection, name: string): boolean =>
  c.schema.fields.some((x) => x.name === name && x.type === typeOfCode(name));
const hasFields = (c: Collection): boolean =>
  OF_CODE.every((name) => name === BANK_AMOUNT || hasField(c, name));
/** A line that the bank has booked in another currency than the owner had said. */
const isAbroad = (said: RowOf, lines: readonly RowOf[]): boolean =>
  lines.some((l) => currencyOf(l.data) !== currencyOf(said.data));
const currencyOf = (x: Values): string => textOf((x['amount'] as Values | null | undefined)?.['currency']);
const once = (groups: readonly (readonly RowOf[])[]): RowOf[] => [...new Set(groups.flat())];
const keyOf = (ids: readonly string[]): string => ids.toSorted().join(' ');
/** A line of the bank as an answer. Its amount stands there where it is another one than the owner had said. */
const inWords = (l: RowOf, isPlain: boolean): string =>
  `${nameOf(l.data)}, ${textOf(l.data['date'])}${isPlain ? '' : `, ${amountOf(l.data)}`}`;
/** What the owner reads of one payment that is one row now. */
function joinedAs({ said, lines }: Pair<RowOf>): string {
  const names = lines.map((l) =>
    lines.length === 1 ? nameOf(l.data) : `${nameOf(l.data)} (${amountOf(l.data)})`,
  );
  const there =
    names.length === 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''}`;
  const isBooked = isAbroad(said, lines);
  const booked = isBooked ? `, booked as ${amountOf(lines[0]?.data ?? {})}` : '';
  return `What you told me, ${nameOf(said.data)}, and ${there} in the file of your bank are one payment of ${amountOf(said.data)}${booked}. It is one row now.`;
}
const isTheirs = (x: RowOf): boolean => x.data['source'] === 'owner';
const alive = (r: Reader, id: string): RowOf | null => {
  const row = findRow(r, id);
  return row === null || row.deletedAt !== null ? null : row;
};
/** The row that a line of the bank was before it was joined. */
function removedLine(r: Reader, c: Collection, ref: string): string | null {
  const row = r
    .prepare(
      `SELECT id FROM records WHERE space = ? AND collection = ? AND deleted_at IS NOT NULL
         AND data ->> '$.ref' = ? AND data ->> '$.amount' IS NOT NULL ORDER BY updated_at DESC, id DESC LIMIT 1`,
    )
    .get([c.space, c.slug, ref]);
  return row === undefined ? null : String(row['id']);
}
const stateOf = (r: Reader, cardId: string): string =>
  String(r.prepare('SELECT state FROM cards WHERE id = ?').get([cardId])?.['state'] ?? '');
const labelsOf = (rows: readonly RowOf[]): Labels => rows.map((x) => x.labels).reduce(unionLabels, NONE);
const privateIn = (space: string, rows: readonly RowOf[]): Labels =>
  unionLabels(labelsOf(rows), { ...NONE, private: true, spaces: [space] });

/** The places that the values of these rows are from. */
function evidenceOf(r: Reader, rows: readonly RowOf[]): Evidence[] {
  const all = rows
    .flatMap((x) => revisionsOf(r, x.id).flatMap((h) => h.evidence))
    .filter((e) => e.field === undefined);
  return [...new Map(all.map((e) => [`${e.kind} ${e.ref}`, e])).values()];
}

/** Where the owner spoke of the row or gave its file, else where they are told of such things. */
function threadOf(t: Tx, x: RowOf): string | null {
  const runId = revisionsOf(t, x.id).findLast((h) => h.runId !== null)?.runId ?? null;
  const threadId = runId === null ? null : (findRun(t, runId)?.threadId ?? null);
  const isThere =
    threadId !== null &&
    t
      .prepare('SELECT 1 AS n FROM threads WHERE id = ? AND archived_at IS NULL AND private_to IS NULL')
      .get([threadId]) !== undefined;
  return isThere ? threadId : noticeThread(t, [x.space]);
}

const asked = (r: Reader): AllAsked => JSON.parse(meta(r, ASKED) ?? '{}') as AllAsked;
const keep = (t: Tx, all: AllAsked, now: number): void =>
  void t
    .prepare(
      `INSERT INTO meta (key, value, created_at) VALUES (?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    )
    .run([ASKED, JSON.stringify(all), now]);
