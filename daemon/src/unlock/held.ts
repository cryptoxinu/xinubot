import { randomUUID } from 'node:crypto';
import type { ClosedRequest, MessageBlock, RequestWay, SessionProof } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { openThread } from '../gateway/open-thread.ts';
import { Visibility } from '../gateway/private.ts';
import type { Host } from '../host.ts';
import { idMaker } from '../ids.ts';
import type { Clock } from '../ports.ts';
import type { Row, Tx } from '../store/index.ts';
import { type Attempts, BY } from './attempts.ts';
import { hasJob, putAside, stopsByWord } from './beside-job.ts';
import { short, tell } from './notices.ts';
import type { HeldRequests, OutsideRequest } from './ports.ts';
import type { Sessions } from './sessions.ts';

/** So long a request waits for the owner. */
const HELD_MS = 24 * 60 * 60_000;
/** More than these at once are no requests of the owner's. */
const MOST = 200;

const WAITS = 'It waits for you. Nothing was done.';
const DONE = {
  carried: 'You had it carried out.',
  not_me: 'You said that it was not you, and it was thrown away.',
  over: 'You did not answer within 24 hours, so it was thrown away.',
} as const;

/** The request as the owner reads it. What they say yes to is this text, so nothing of it is cut. */
export const asksOf = (blocks: readonly MessageBlock[]): string =>
  blocks
    .map((b) => (b.type === 'text' ? b.text : b.type === 'attachment' ? '[a file]' : ''))
    .filter((s) => s !== '')
    .join('\n');

/** What was asked while no app of the owner was open. */
export class Held implements HeldRequests {
  readonly #h: () => Host;
  readonly #sessions: Sessions;
  readonly #attempts: Attempts;
  readonly #newId: ReturnType<typeof idMaker>;

  constructor(o: { host: () => Host; sessions: Sessions; attempts: Attempts; clock: Clock }) {
    this.#newId = idMaker(o.clock);
    this.#h = o.host;
    this.#sessions = o.sessions;
    this.#attempts = o.attempts;
  }

  hold(t: Tx, q: OutsideRequest): string | null {
    const { way, who, address, bot, space } = q;
    const from = { way, who, ...(address === undefined ? {} : { address }) };
    if (address !== undefined && this.#attempts.isBlocked(t, way, address)) {
      this.#attempts.note(t, { ...from, kind: 'blocked', done: 'You blocked them, so it was thrown away.' });
      return null;
    }
    if (stopsByWord(t, this.#h(), q)) return null;
    const blocks = q.blocks.map((b) =>
      b.type === 'text' ? { ...b, text: t.clean(b.text, null), inputKind: 'typed' as const } : b,
    );
    return this.#keep(t, { ...from, bot, space, blocks });
  }

  besideJob(r: Reader, threadId: string, proof: string | undefined): ReturnType<HeldRequests['besideJob']> {
    if (proof?.startsWith('closed:') !== true || !hasJob(r, threadId)) return null;
    return (t, messageId) => {
      const runId = putAside(t, this.#h(), threadId, () => this.#newId('run'));
      this.holdMessage(t, messageId);
      return runId;
    };
  }

  holdMessage(t: Tx, messageId: string): string | null {
    const there = t.prepare('SELECT id FROM held_requests WHERE source_message = ?').get([messageId]);
    if (there !== undefined) return String(there['id']);
    const m = t
      .prepare(
        `SELECT m.blocks, m.proof, m.thread_id, m.device_id, d.name, th.bot, th.space FROM messages m
         JOIN threads th ON th.id = m.thread_id JOIN devices d ON d.id = m.device_id
         WHERE m.id = ? AND m.role = 'owner' AND m.proof GLOB 'closed:*'`,
      )
      .get([messageId]);
    if (m === undefined) return null;
    return this.#keep(t, {
      ...{ way: String(m['proof']).slice('closed:'.length) as RequestWay, who: String(m['name']) },
      ...{ bot: String(m['bot']), space: String(m['space']), threadId: String(m['thread_id']) },
      ...{ deviceId: String(m['device_id']), messageId },
      blocks: JSON.parse(String(m['blocks'])) as MessageBlock[],
    });
  }

  #keep(
    t: Tx,
    q: OutsideRequest & { threadId?: string; deviceId?: string; messageId?: string },
  ): string | null {
    const now = this.#h().clock.now();
    const { way, who, address, deviceId } = q;
    const asks = asksOf(q.blocks);
    const from = {
      ...{ kind: 'held' as const, way, who, asked: asks },
      ...(address === undefined ? {} : { address }),
      ...(deviceId === undefined ? {} : { deviceId }),
    };
    if (waiting(t).length >= MOST) {
      this.#attempts.note(t, { ...from, done: 'Too many were waiting already, so it was thrown away.' });
      return null;
    }
    const id = `hld_${randomUUID()}`;
    t.prepare(
      `INSERT INTO held_requests (id, way, who, address, device_id, bot, space, thread_id, source_message, blocks, state,
         until, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting', ?, ?)`,
    ).run([
      ...[id, way, t.clean(who, null), address ?? null, deviceId ?? null, q.bot, q.space],
      ...[q.threadId ?? null, q.messageId ?? null, JSON.stringify(q.blocks), now + HELD_MS, now],
    ]);
    this.#attempts.note(t, { ...from, heldId: id, done: WAITS });
    this.#tell(t);
    return id;
  }

  /** What this device may see: a request out of a talk that is private to another one is not there. */
  list(r: Reader, deviceId: string): ClosedRequest[] {
    const now = this.#h().clock.now();
    return waiting(r)
      .filter((row) => Number(row['until']) > now && isSeen(r, row, deviceId))
      .map((row) => ({
        ...{ id: String(row['id']), way: row['way'] as RequestWay, bot: String(row['bot']) },
        who:
          typeof row['address'] === 'string' && row['address'] !== row['who']
            ? `${String(row['who'])} (${row['address']})`
            : String(row['who']),
        asks: asksOf(JSON.parse(String(row['blocks'])) as MessageBlock[]),
        ...{ at: Number(row['created_at']), until: Number(row['until']) },
        ...(typeof row['device_id'] === 'string' ? { deviceId: row['device_id'] } : {}),
      }));
  }

  /** The owner's yes, proved in an open session over the very words. It becomes an order of theirs, once. */
  carry(
    t: Tx,
    { id, deviceId, op, session }: { id: string; deviceId: string; op: string; session: SessionProof },
  ): { threadId: string; messageId: string; runId: string } {
    const row = this.#waiting(t, id, deviceId);
    const blocks = JSON.parse(String(row['blocks'])) as MessageBlock[];
    this.#sessions.proofOf(t, { deviceId, op, threadId: id, words: asksOf(blocks), session });
    const [bot, space] = [String(row['bot']), String(row['space'])];
    const threadId = typeof row['thread_id'] === 'string' ? row['thread_id'] : this.#threadFor(t, bot, space);
    this.#h().optional('roster')?.require(t, bot, space);
    const accepted = t.acceptOwnerMessage({
      deviceId,
      clientOpId: op,
      threadId,
      blocks,
      proof: `held:${id}`,
    });
    this.#end(t, id, 'carried', deviceId);
    return { threadId, messageId: accepted.messageId, runId: accepted.runId };
  }

  /** Whoever holds a device of the owner may say no: it takes something away and gives nothing. */
  notMe(t: Tx, id: string, deviceId: string): void {
    this.#waiting(t, id, deviceId);
    this.#end(t, id, 'not_me', deviceId);
  }

  /** Those whose time is over go, with their words. */
  sweep(t: Tx): void {
    const now = this.#h().clock.now();
    for (const row of waiting(t))
      if (Number(row['until']) <= now) this.#end(t, String(row['id']), 'over', null);
  }

  #waiting(t: Tx, id: string, deviceId: string): Row {
    const row = t.prepare('SELECT * FROM held_requests WHERE id = ?').get([id]);
    if (row === undefined || !isSeen(t, row, deviceId))
      throw new XinuError('not_found', 'there is no such request');
    if (row['state'] !== 'waiting' || Number(row['until']) <= this.#h().clock.now())
      throw new XinuError('conflict', 'this request does not wait any more');
    return row;
  }

  #end(t: Tx, id: string, state: keyof typeof DONE, by: string | null): void {
    t.prepare(
      "UPDATE held_requests SET state = ?, blocks = '[]', decided_by = ?, decided_at = ? WHERE id = ?",
    ).run([state, by, this.#h().clock.now(), id]);
    this.#attempts.settle(t, id, DONE[state]);
    this.#tell(t);
  }

  /** The newest talk with this bot that every device sees, or a new one. */
  #threadFor(t: Tx, bot: string, space: string): string {
    const row = t
      .prepare(
        `SELECT id FROM threads WHERE bot = ? AND space = ? AND archived_at IS NULL AND private_to IS NULL
         ORDER BY id DESC LIMIT 1`,
      )
      .get([bot, space]);
    return row === undefined ? openThread(t, this.#h(), { bot, space }).thread.id : String(row['id']);
  }

  #tell(t: Tx): void {
    const all = waiting(t);
    const last = all.at(-1);
    if (last === undefined) {
      tell(t, 'held_request', null);
      return;
    }
    // Words out of a private talk stand in no card that every device shows.
    const isPrivate = typeof last['thread_id'] === 'string' && !isShared(t, last['thread_id']);
    const asks = short(asksOf(JSON.parse(String(last['blocks'])) as MessageBlock[]));
    const said = isPrivate || asks === '' ? '' : `: “${asks}”`;
    const by = `${String(last['who'])} asked ${BY[last['way'] as RequestWay]}${said}`;
    tell(
      t,
      'held_request',
      all.length === 1
        ? `While your app was closed, ${by}. Nothing was done. Open it to say yes, or that it was not you.`
        : `${all.length} requests came while your app was closed, and nothing was done. The last one: ${by}.`,
      String(last['id']),
    );
  }
}

const waiting = (r: Reader): Row[] =>
  r.prepare("SELECT * FROM held_requests WHERE state = 'waiting' ORDER BY created_at, rowid").all();
const isSeen = (r: Reader, row: Row, deviceId: string): boolean =>
  typeof row['thread_id'] !== 'string' || new Visibility(r, deviceId).thread(row['thread_id']);
const isShared = (r: Reader, threadId: string): boolean =>
  r.prepare('SELECT 1 AS n FROM threads WHERE id = ? AND private_to IS NULL').get([threadId]) !== undefined;
