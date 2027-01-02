import type {
  EventFrame,
  MissedEntry,
  OwnerStateEntry,
  PurgeApplied,
  Snapshot,
  StatePage,
  SyncPage,
} from '@xinu/proto';
import { XinuError } from '../errors.ts';
import { expectedBackAt } from '../engine/module.ts';
import { ACTIVE } from '../engine/rows.ts';
import type { Host } from '../host.ts';
import { type OwnerStateRow, type Row, type Tx, cardRecord } from '../store/index.ts';
import { type Cut, Cuts, type Entry, LISTS, type Place, START, fittingBots, partOf } from './cuts.ts';
import { isPaused } from './meta.ts';
import type { Owners } from './owners.ts';
import { Visibility, frameFor } from './private.ts';
import { messageRecord, snapshotRun, threadRecord } from './records.ts';
import { stateEntry } from './state.ts';

/** The most events of a page, and the most bytes. */
export const PAGE = 500;
export const PAGE_BYTES = 1024 * 1024;
/** A client that lacks more events than this starts from a snapshot. */
export const MOST_MISSING = 5000;
const MESSAGES_PER_THREAD = 50;
/** How many lines of the ledger are loaded at a time. */
const LEDGER_LINES = 100;

/** Why a cursor cannot be read on from, as the answer that says so; null when it can (rule 16). */
export function needsSnapshot(
  head: { epoch: number; seq: number },
  at: { epoch: number; after: number },
): XinuError | null {
  if (head.epoch === at.epoch && at.after <= head.seq && head.seq - at.after <= MOST_MISSING) return null;
  return new XinuError('snapshot_required', 'start from a snapshot', { epoch: head.epoch, seq: head.seq });
}

export class Sync {
  readonly #h: () => Host;
  readonly #owners: Owners;
  #cuts: Cuts | null = null;

  constructor(o: { host: () => Host; owners: Owners }) {
    this.#h = o.host;
    this.#owners = o.owners;
  }

  /** While the daemon serves. A purge ends each cut, so that a client learns of it before it reads on. */
  open(): () => void {
    const { store, clock } = this.#h();
    const cuts = new Cuts(clock);
    this.#cuts = cuts;
    const undo = store.onCommit((rows) => {
      if (rows.some((e) => e.type === 'purge.applied')) cuts.clear();
    });
    return () => {
      undo();
      cuts.clear();
    };
  }

  /** When a device may expect to hear next: the end of a planned stop while one stands, else the next delivery. */
  #next(t: Tx): number | null {
    const back = expectedBackAt(t, this.#h().clock.now());
    return back ?? this.#owners.now('nextDelivery')?.at() ?? null;
  }

  /** Also one that the full disk has not taken yet. */
  #isPaused(t: Tx): boolean {
    return this.#h().port('pauseSwitch').isHeld || isPaused(t);
  }

  page(t: Tx, deviceId: string, q: { after: number; epoch: number }): SyncPage {
    const { store } = this.#h();
    const head = store.head();
    const refused = needsSnapshot(head, q);
    if (refused !== null) throw refused;
    const seen = new Visibility(t, deviceId);
    const rows = store.readEvents({ after: q.after, limit: PAGE, maxBytes: PAGE_BYTES });
    const next = rows.at(-1)?.seq ?? q.after;
    return {
      epoch: head.epoch,
      events: rows.map((e) => frameFor(e, seen, store, deviceId) as unknown as EventFrame),
      ...{ next, more: next < head.seq, nextExpectedAt: this.#next(t) },
    };
  }

  states(t: Tx, deviceId: string, after: number): StatePage {
    const { store } = this.#h();
    const rows = store.ownerState({ after, limit: PAGE, maxBytes: PAGE_BYTES });
    const head = store.stateHead();
    const stateSeq = rows.at(-1)?.stateSeq ?? head;
    return { stateSeq, entries: this.#shown(t, deviceId, rows), more: stateSeq < head };
  }

  #shown(t: Tx, deviceId: string, rows: OwnerStateRow[]): OwnerStateEntry[] {
    const seen = new Visibility(t, deviceId);
    return rows.filter((r) => seen.stateKey(r.key)).map(stateEntry);
  }

  /** Begins a cut through everything and gives its first part; `next` leads through the others. */
  snapshot(t: Tx, deviceId: string, ledger: number, all: Snapshot['bots']): Snapshot {
    const { store, log } = this.#h();
    const bots = fittingBots(all);
    if (bots.length < all.length)
      log.error('gateway.too_many_bots', new Error('some are left out'), { left: all.length - bots.length });
    const { epoch, seq } = store.head();
    // Rows are numbered in the order they came, and the database is never given a VACUUM, which might change that.
    const newest = (table: 'threads' | 'cards' | 'runs' | 'messages'): number =>
      Number(t.prepare(`SELECT ifnull(max(rowid), 0) AS n FROM ${table}`).get()?.['n']);
    const cut: Cut = {
      numbers: {
        ...{
          epoch,
          seq,
          stateSeq: store.stateHead(),
          ledgerN: this.#h().optional('ledgerPort')?.head() ?? 0,
        },
        ...{ nextExpectedAt: this.#next(t), paused: this.#isPaused(t), inbox: store.inbox(deviceId) },
      },
      ...{ bots, ledger },
      newest: {
        ...{ threads: newest('threads'), cards: newest('cards') },
        ...{ runs: newest('runs'), messages: newest('messages') },
      },
    };
    const part = partOf(this.#entries(t, deviceId, cut, START), PAGE_BYTES);
    // A snapshot that fits into one part leaves nothing behind.
    if (part.next === null) this.#cuts?.drop(deviceId);
    else part.next = `${this.#cuts?.begin(deviceId, cut) ?? ''}.${part.next}`;
    return { ...cut.numbers, ...part };
  }

  /** A later part of the cut that this device began, read now. */
  part(t: Tx, deviceId: string, token: string): Snapshot {
    const { epoch, seq } = this.#h().store.head();
    const found = this.#cuts?.find(deviceId, token) ?? null;
    if (found === null || found.cut.numbers.epoch !== epoch)
      throw new XinuError('snapshot_required', 'this snapshot is gone. Begin a new one', { epoch, seq });
    const { id, cut, from } = found;
    const part = partOf(this.#entries(t, deviceId, cut, from), PAGE_BYTES);
    return { ...cut.numbers, ...part, next: part.next === null ? null : `${id}.${part.next}` };
  }

  /** The lines of the ledger after one up to another, a few at a time. */
  *#missed(after: number, upTo: number): Generator<MissedEntry> {
    const port = this.#h().optional('ledgerPort');
    while (port !== null && after < upTo) {
      const lines = port.since(after, upTo, LEDGER_LINES);
      yield* lines;
      if (lines.length < LEDGER_LINES) return;
      after = lines.at(-1)?.n ?? upTo;
    }
  }

  /**
   * What the cut holds from a place on, read one by one, so that no more than a part is ever in memory. A row that
   * changed since the cut comes as it is now, and a card that was settled, a run that ended or a state that has a newer
   * value not at all: the event or the state after the cut brings each of them (contracts section 4).
   */
  *#entries(t: Tx, deviceId: string, cut: Cut, from: Place): Generator<Entry> {
    const { store } = this.#h();
    const { newest, numbers } = cut;
    const seen = new Visibility(t, deviceId);
    for (const [list, name] of LISTS.entries()) {
      if (list < from.list) continue;
      let { after, skip } = list === from.list ? from : START;
      const behind = (n: number): Place => ({ list, after: n, skip: 0 });
      switch (name) {
        case 'missed':
          for (const m of this.#missed(Math.max(after, cut.ledger), numbers.ledgerN))
            yield { list: 'missed', entry: withSeqs(t, m), next: behind(m.n) };
          break;
        case 'threads':
          for (const [n, row] of rows(t, 'SELECT rowid AS n, * FROM threads WHERE', after, newest.threads)) {
            const entry = threadRecord(row);
            if (seen.thread(entry.id)) yield { list: 'threads', entry, next: behind(n) };
          }
          break;
        case 'bots':
          for (let entry = cut.bots[after]; entry !== undefined; entry = cut.bots[after])
            yield { list: 'bots', entry, next: behind(++after) };
          break;
        case 'cards': {
          const open = "SELECT rowid AS n, * FROM cards WHERE state = 'open' AND";
          for (const [n, row] of rows(t, open, after, newest.cards)) {
            const entry = cardRecord(row);
            if (seen.card(entry)) yield { list: 'cards', entry: seen.cardForDevice(entry), next: behind(n) };
          }
          break;
        }
        case 'runs': {
          const active = `SELECT rowid AS n, * FROM runs WHERE state IN (${ACTIVE.map((s) => `'${s}'`).join()}) AND`;
          for (const [n, row] of rows(t, active, after, newest.runs)) {
            const entry = snapshotRun(row);
            if (seen.thread(entry.threadId)) yield { list: 'runs', entry, next: behind(n) };
          }
          break;
        }
        case 'state':
          for (;;) {
            const [row] = store.ownerState({ after, limit: 1 });
            if (row === undefined || row.stateSeq > numbers.stateSeq) break;
            after = row.stateSeq;
            if (seen.stateKey(row.key)) yield { list: 'state', entry: stateEntry(row), next: behind(after) };
          }
          break;
        case 'messages': {
          // `after` is the thread whose messages are done, `skip` how many of the next one.
          const last = t.prepare(
            'SELECT rowid AS n FROM messages WHERE thread_id = ? AND rowid <= ? ORDER BY rowid DESC LIMIT ?',
          );
          const one = t.prepare('SELECT * FROM messages WHERE rowid = ?');
          for (const [n, row] of rows(t, 'SELECT rowid AS n, id FROM threads WHERE', after, newest.threads)) {
            const id = String(row['id']);
            const all = seen.thread(id)
              ? last.all([id, newest.messages, MESSAGES_PER_THREAD]).toReversed()
              : [];
            for (let i = skip; i < all.length; i++) {
              const message = one.get([Number(all[i]?.['n'])]);
              const next = { list, after, skip: i + 1 };
              if (message !== undefined)
                yield { list: 'messages', entry: messageRecord(t, message, seen), next };
            }
            [after, skip] = [n, 0];
          }
        }
      }
    }
  }
}

/** The rows after a number up to another one, each read when it is asked for. */
function* rows(t: Tx, select: string, after: number, upTo: number): Generator<[number, Row]> {
  const next = t.prepare(`${select} rowid > ? AND rowid <= ? ORDER BY rowid LIMIT 1`);
  for (let row = next.get([after, upTo]); row !== undefined; row = next.get([after, upTo])) {
    after = Number(row['n']);
    yield [after, row];
  }
}

/** The events that a purge emptied and what it reworded, from its stored event; left out when a restore lost that one. */
function withSeqs(t: Tx, m: MissedEntry): MissedEntry {
  if (m.kind !== 'purge') return m;
  const row = t
    .prepare("SELECT payload FROM events WHERE type = 'purge.applied' AND json_extract(payload, '$.n') = ?")
    .get([m.n]);
  if (row === undefined) {
    const rest = { ...m };
    delete rest.seqs;
    return rest;
  }
  const { seqs, reworded } = JSON.parse(String(row['payload'])) as PurgeApplied;
  return { ...m, seqs, ...(reworded === undefined ? {} : { reworded }) };
}
