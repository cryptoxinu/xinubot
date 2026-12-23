import type {
  EventFrame,
  Json,
  JsonObject,
  MissedEntry,
  OwnerStateEntry,
  Snapshot,
  StatePage,
  SyncPage,
} from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Host } from '../host.ts';
import { type OwnerStateRow, type Tx, cardRecord } from '../store/index.ts';
import { Cuts, split } from './cuts.ts';
import type { Owners } from './owners.ts';
import { Visibility, frameFor, hidden } from './private.ts';
import { messageRecord, threadRecord } from './records.ts';
import { stateEntry } from './state.ts';

/** The most events of a page, and the most bytes. One event that is larger comes in a page of its own. */
export const PAGE = 500;
export const PAGE_BYTES = 1024 * 1024;
/** A client that lacks more events than this starts from a snapshot. */
export const MOST_MISSING = 5000;
const MESSAGES_PER_THREAD = 50;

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

  /** While the daemon serves. What waits in parts would otherwise outlive a purge. */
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

  #next(): number | null {
    return this.#owners.now('nextDelivery')?.at() ?? null;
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
      ...{ next, more: next < head.seq, nextExpectedAt: this.#next() },
    };
  }

  states(t: Tx, deviceId: string, after: number): StatePage {
    const { store } = this.#h();
    const rows = store.ownerState({ after, maxBytes: PAGE_BYTES });
    const head = store.stateHead();
    const stateSeq = rows.at(-1)?.stateSeq ?? head;
    return { stateSeq, entries: this.#shown(t, deviceId, rows), more: stateSeq < head };
  }

  #shown(t: Tx, deviceId: string, rows: OwnerStateRow[]): OwnerStateEntry[] {
    const seen = new Visibility(t, deviceId);
    return rows.filter((r) => seen.stateKey(r.key)).map(stateEntry);
  }

  /** One cut through everything. The first part comes back; its `next` leads through the others. */
  snapshot(t: Tx, deviceId: string, ledger: number, bots: Snapshot['bots']): Snapshot {
    const parts = split(this.#whole(t, deviceId, ledger, bots), PAGE_BYTES);
    return this.#cuts?.begin(deviceId, parts) ?? parts[0] ?? hidden('snapshot');
  }

  /** A later part of the cut that this device began. */
  part(deviceId: string, token: string): Snapshot {
    const { epoch, seq } = this.#h().store.head();
    const part = this.#cuts?.part(deviceId, token) ?? null;
    if (part === null || part.epoch !== epoch)
      throw new XinuError('snapshot_required', 'this snapshot is gone. Begin a new one', { epoch, seq });
    return part;
  }

  /** `bots`: from the lane that keeps them; empty until then. */
  #whole(t: Tx, deviceId: string, ledger: number, bots: Snapshot['bots']): Snapshot {
    const { store } = this.#h();
    const { epoch, seq } = store.head();
    const seen = new Visibility(t, deviceId);
    const threads = t
      .prepare('SELECT * FROM threads ORDER BY created_at, id')
      .all()
      .map(threadRecord)
      .filter((x) => seen.thread(x.id));
    const newest = t.prepare(
      'SELECT * FROM (SELECT * FROM messages WHERE thread_id = ? ORDER BY created_at DESC, id DESC LIMIT ?) ORDER BY created_at, id',
    );
    const cards = t
      .prepare("SELECT * FROM cards WHERE state = 'open' ORDER BY created_at, id")
      .all()
      .map(cardRecord);
    const { ledgerN, missed } = this.#h().optional('ledgerPort')?.since(ledger) ?? { ledgerN: 0, missed: [] };
    return {
      ...{ epoch, seq, stateSeq: store.stateHead(), ledgerN, missed: missed.map((m) => withSeqs(t, m)) },
      nextExpectedAt: this.#next(),
      threads,
      messages: threads.flatMap((x) => newest.all([x.id, MESSAGES_PER_THREAD]).map(messageRecord)),
      ...{ bots, inbox: store.inbox(deviceId) },
      cards: cards.filter((c) => seen.thread(c.threadId)),
      state: this.#shown(t, deviceId, store.ownerState({ after: 0 })),
      next: null,
    };
  }
}

/** The events that a purge emptied, from its stored event; left out when a restore lost that one. */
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
  const { seqs } = JSON.parse(String(row['payload'])) as JsonObject & { seqs: Json };
  return { ...m, seqs: seqs as number[] };
}
