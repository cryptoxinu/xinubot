import type { Labels } from '@xinu/proto';
import { noticeThread, putNotice } from '../engine/health.ts';
import { isClosedSpace } from '../engine/registry.ts';
import { type Reader, findRun, meta } from '../engine/rows.ts';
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
  MAYBE,
  OF_CODE,
  OTHERS,
  type Pair,
  bankOf,
  isOfBank,
  isShell,
  isSaidAlone,
  othersOf,
  samePayments,
} from './views/same.ts';
import { TRANSACTIONS } from './views/trackers.ts';

/** The questions that wait, by the id of their card. It holds ids alone, and a purge finds the cards by them. */
export const ASKED = 'money_asked';
interface Asked {
  space: string;
  said: string;
  /** The rows of the bank among which the owner chooses. */
  lines: string[];
  /** Which of these each answer means. */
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
      if (row !== null && row.deletedAt === null) this.#apart(t, row, [String(ref)]);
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
    const lines = a.lines.map((id) => alive(t, id));
    if (said === null || !isSaidAlone(said.data) || lines.every((l) => l === null)) {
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
    const line = at === undefined ? undefined : lines[at];
    if (line == null) {
      if (answer === NONE_OF_THEM)
        this.#apart(
          t,
          said,
          lines.flatMap((l) => (l === null ? [] : [textOf(l.data['ref'])])),
        );
      return true;
    }
    this.#join(t, [{ said, line }]);
    return true;
  }

  #inSpace(t: Tx, c: Collection, left: AllAsked): void {
    if (liveRows(t, c).some((x) => isShell(x.data))) this.#tidy(t, c);
    const rows = liveRows(t, c);
    this.#splitAgain(t, rows);
    const said = rows.filter((x) => isSaidAlone(x.data));
    const { sure, open } = samePayments(
      said,
      rows.filter((x) => isOfBank(x.data)),
    );
    // What the owner has written into a line of the bank is not taken away by code.
    const [clear, theirs] = [sure.filter((p) => !isTheirs(p.line)), sure.filter((p) => isTheirs(p.line))];
    if (clear.length > 0) this.#join(t, clear);
    const doubted = new Map<string, readonly RowOf[]>([
      ...open.map((o) => [o.said.id, o.lines] as const),
      ...theirs.map((p) => [p.said.id, [p.line]] as const),
    ]);
    const joined = new Set(clear.map((p) => p.said.id));
    for (const x of said) {
      if (joined.has(x.id)) continue;
      const lines = doubted.get(x.id) ?? [];
      const refs = lines.map((l) => textOf(l.data['ref'])).join('\n');
      if (textOf(x.data[MAYBE]) !== refs)
        this.#write(t, x, { [MAYBE]: refs === '' ? null : refs }, { labels: labelsOf(lines), from: lines });
    }
    const waiting = Object.values(left);
    let isRoom = MOST_ASKED - Object.keys(left).filter((id) => stateOf(t, id) === 'open').length;
    for (const x of said) {
      const lines = joined.has(x.id) ? [] : (doubted.get(x.id) ?? []).slice(0, MOST_LINES);
      const known = waiting.filter((a) => a.said === x.id).flatMap((a) => a.lines);
      // Nothing is left to choose from, as after a change of its day or its account.
      if (lines.length === 0) this.#close(t, x.id, left);
      if (isRoom <= 0 || lines.every((l) => known.includes(l.id))) continue;
      const cardId = this.#ask(t, x, lines, left);
      if (cardId === null) return;
      isRoom--;
    }
  }

  /** Of a payment whose words were deleted, the line of the bank stands for itself again. */
  #tidy(t: Tx, c: Collection): void {
    const writer = this.#p.trackers().sheet;
    const change = writer.newChange();
    for (const { id, data, labels } of liveRows(t, c)) {
      if (!isShell(data)) continue;
      const line = isEmpty(data['bank_ref']) ? null : removedLine(t, c, data);
      writer.remove(t, c, { recordId: id, changeId: change, labels, evidence: [] });
      if (line !== null) writer.back(t, line, change);
    }
  }

  /** A line of the bank that the owner has brought back by hand is a payment of its own. */
  #splitAgain(t: Tx, rows: readonly RowOf[]): void {
    const lines = rows.filter((x) => isOfBank(x.data));
    for (const x of rows.filter((y) => !isEmpty(y.data['bank_ref']) && !isOfBank(y.data))) {
      const back = lines.find(
        (l) => sameKey(l.data['ref'], x.data['bank_ref']) && sameKey(l.data['account'], x.data['account']),
      );
      if (back !== undefined) this.#apart(t, x, [textOf(back.data['ref'])]);
    }
  }

  #close(t: Tx, said: string, left: AllAsked): void {
    for (const [cardId, a] of Object.entries(left)) {
      if (a.said !== said) continue;
      if (stateOf(t, cardId) === 'open') t.updateCard(cardId, { state: 'superseded' });
      delete left[cardId];
    }
  }
  #ask(t: Tx, said: RowOf, lines: readonly RowOf[], left: AllAsked): string | null {
    const threadId = threadOf(t, said);
    if (threadId === null) return null;
    // Two lines that read the same are one answer: which of them it is makes no difference.
    const options = new Map<string, number>();
    lines.forEach((l, i) => {
      const text = `${nameOf(l.data)}, ${textOf(l.data['date'])}`;
      if (!options.has(text)) options.set(text, i);
    });
    this.#close(t, said.id, left);
    const cardId = t.putCard({
      ...{ kind: 'question', threadId, createdBy: 'engine', labels: privateIn(said.space, [said, ...lines]) },
      body: {
        prompt: `You told me of ${nameOf(said.data)}, ${amountOf(said.data)}, on ${textOf(said.data['date'])}. Which line of your bank is it?`,
        ...{ options: [...options.keys(), NONE_OF_THEM], allowFreeText: false },
      },
    });
    left[cardId] = {
      ...{ space: said.space, said: said.id, lines: lines.map((l) => l.id), options: [...options.values()] },
    };
    return cardId;
  }

  /** Two rows become the one of the owner, which has the line of the bank beside their words. */
  #join(t: Tx, pairs: readonly Pair<RowOf>[]): void {
    const writer = this.#p.trackers().sheet;
    const change = writer.newChange();
    for (const { said, line } of pairs) {
      const { account = null } = line.data;
      const values = {
        ...bankOf(line.data),
        ...(isEmpty(said.data['account']) ? { account } : {}),
        [MAYBE]: null,
      };
      this.#write(t, said, values, { labels: line.labels, from: [line], change });
      const c = findCollection(t, line.space, line.collection);
      if (c !== null)
        writer.remove(t, c, {
          ...{ recordId: line.id, changeId: change, labels: line.labels },
          evidence: evidenceOf(t, [line]),
        });
    }
    const [first] = pairs;
    if (first === undefined) return;
    const { said, line } = first;
    const text =
      pairs.length === 1
        ? `What you told me, ${nameOf(said.data)}, and ${nameOf(line.data)} in the file of your bank are one payment of ${amountOf(line.data)}. It is one row now.`
        : `${pairs.length} payments that you had told me are in the file of your bank too. Each is one row now.`;
    const threadId = threadOf(t, line) ?? threadOf(t, said);
    if (threadId === null) return;
    const card = putNotice(t, {
      ...{ code: FILLED, text, actions: ['undo', 'ack'], threadId },
      labels: privateIn(
        said.space,
        pairs.flatMap((p) => [p.said, p.line]),
      ),
    });
    if (card !== null) writer.rename(t, change, card);
  }

  #apart(t: Tx, said: RowOf, refs: readonly string[]): void {
    const others = [...new Set([...othersOf(said.data), ...refs])].join('\n');
    const bank = isEmpty(said.data['bank_ref']) ? {} : { bank_ref: null, bank_text: null, bank_date: null };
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

const hasFields = (c: Collection): boolean => OF_CODE.every((f) => c.schema.fields.some((x) => x.name === f));
const isTheirs = (x: RowOf): boolean => x.data['source'] === 'owner';
const alive = (r: Reader, id: string): RowOf | null => {
  const row = findRow(r, id);
  return row === null || row.deletedAt !== null ? null : row;
};
/** The row that a line of the bank was before it was joined. */
function removedLine(r: Reader, c: Collection, joined: Values): string | null {
  const row = r
    .prepare(
      `SELECT id FROM records WHERE space = ? AND collection = ? AND deleted_at IS NOT NULL
         AND data ->> '$.ref' = ? AND data ->> '$.amount' IS NOT NULL ORDER BY updated_at DESC, id DESC LIMIT 1`,
    )
    .get([c.space, c.slug, textOf(joined['bank_ref'])]);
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
