import type {
  EventFrame,
  Json,
  JsonObject,
  MissedEntry,
  OwnerStateEntry,
  Snapshot,
  SyncPage,
} from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Host } from '../host.ts';
import { type Tx, cardRecord } from '../store/index.ts';
import { Visibility, frameFor } from './private.ts';
import { messageRecord, threadRecord } from './records.ts';
import { stateEntry } from './state.ts';

export const PAGE = 500;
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

  constructor(host: () => Host) {
    this.#h = host;
  }

  #next(): number | null {
    return this.#h().optional('nextDelivery')?.at() ?? null;
  }

  page(t: Tx, deviceId: string, q: { after: number; epoch: number }): SyncPage {
    const { store } = this.#h();
    const head = store.head();
    const refused = needsSnapshot(head, q);
    if (refused !== null) throw refused;
    const seen = new Visibility(t, deviceId);
    const rows = store.readEvents({ after: q.after, limit: PAGE });
    const next = rows.at(-1)?.seq ?? q.after;
    return {
      epoch: head.epoch,
      events: rows.map((e) => frameFor(e, seen, store, deviceId) as unknown as EventFrame),
      ...{ next, more: next < head.seq, nextExpectedAt: this.#next() },
    };
  }

  states(t: Tx, deviceId: string, after: number): { stateSeq: number; entries: OwnerStateEntry[] } {
    const { store } = this.#h();
    const seen = new Visibility(t, deviceId);
    const rows = store.ownerState({ after });
    const stateSeq = rows.at(-1)?.stateSeq ?? store.ownerState({ after: 0 }).at(-1)?.stateSeq ?? 0;
    return { stateSeq, entries: rows.filter((r) => seen.stateKey(r.key)).map(stateEntry) };
  }

  /** `bots`: from the lane that keeps them; empty until then. */
  snapshot(t: Tx, deviceId: string, ledger: number, bots: Snapshot['bots']): Snapshot {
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
    const { stateSeq, entries } = this.states(t, deviceId, 0);
    return {
      ...{ epoch, seq, stateSeq, ledgerN, missed: missed.map((m) => withSeqs(t, m)) },
      nextExpectedAt: this.#next(),
      threads,
      messages: threads.flatMap((x) => newest.all([x.id, MESSAGES_PER_THREAD]).map(messageRecord)),
      ...{ bots, inbox: store.inbox(deviceId) },
      cards: cards.filter((c) => seen.thread(c.threadId)),
      state: entries,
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
