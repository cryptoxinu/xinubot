import type { ClosedRequest, MessageBlock, RequestWay, SessionProof } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { Visibility } from '../gateway/private.ts';
import type { Host } from '../host.ts';
import { CLOSED_WORDS, WHILE_CLOSED } from '../policy/closed-app.ts';
import type { Tx } from '../store/index.ts';
import { type Attempts, BY } from './attempts.ts';
import { short, tell } from './notices.ts';
import type { Sessions } from './sessions.ts';

const DAY_MS = 24 * 60 * 60_000;
/** A sheet ends after a day. The request behind it can still have its yes for so long. */
const KEPT_MS = 7 * DAY_MS;

/** What the owner says yes to is this text, so nothing of it is cut. */
export const asksOf = (blocks: readonly MessageBlock[]): string =>
  blocks
    .map((b) => (b.type === 'text' ? b.text : b.type === 'attachment' ? '[a file]' : ''))
    .filter((s) => s !== '')
    .join('\n');

/** Words that came while the app was closed, and the acts that wait for the owner because of them. */
interface Request {
  /** The newest of its messages. */
  id: string;
  messages: { id: string; runId: string; blocks: MessageBlock[] }[];
  threadId: string;
  bot: string;
  isPrivate: boolean;
  way: RequestWay;
  who: string;
  deviceId: string;
  at: number;
  asks: string;
  /** Those that have a sheet now. */
  actions: string[];
}

/** From rows that are there anyway: nothing of a request is stored twice, and none is lost when its sheet has ended. */
function waiting(r: Reader, now: number): Request[] {
  const acts = r
    .prepare(
      `SELECT id, run_id, state FROM actions WHERE created_at >= ? AND decision LIKE '%"${WHILE_CLOSED}"%' ORDER BY rowid`,
    )
    .all([now - KEPT_MS]);
  const found = new Map<string, { request: Request; last: string }>();
  const byRun = new Map<string, Request | null>();
  for (const act of acts) {
    const runId = String(act['run_id']);
    const request = byRun.get(runId) ?? requestOf(r, runId);
    byRun.set(runId, request);
    if (request === null) continue;
    const at = found.get(request.id) ?? { request, last: '' };
    at.last = String(act['state']);
    if (at.last === 'proposed') at.request.actions.push(String(act['id']));
    found.set(request.id, at);
  }
  return [...found.values()]
    .filter(({ request, last }) => request.actions.length > 0 || ['expired', 'superseded'].includes(last))
    .map(({ request }) => request)
    .sort((a, b) => a.at - b.at);
}

function requestOf(r: Reader, runId: string): Request | null {
  const rows = r
    .prepare(
      `SELECT m.id, m.run_id, m.blocks, m.proof, m.created_at, m.thread_id, m.device_id, d.name, h.bot, h.private_to
       FROM messages m JOIN threads h ON h.id = m.thread_id LEFT JOIN devices d ON d.id = m.device_id
       WHERE m.id IN (${CLOSED_WORDS}) AND m.proof GLOB 'closed:*' ORDER BY m.n`,
    )
    .all([runId]);
  const last = rows.at(-1);
  if (last === undefined) return null;
  const messages = rows.map((m) => ({
    ...{ id: String(m['id']), runId: String(m['run_id']) },
    blocks: JSON.parse(String(m['blocks'])) as MessageBlock[],
  }));
  return {
    ...{ id: String(last['id']), messages, threadId: String(last['thread_id']), bot: String(last['bot']) },
    ...{ isPrivate: last['private_to'] !== null, who: String(last['name'] ?? 'A device') },
    ...{ way: String(last['proof']).slice('closed:'.length) as RequestWay, at: Number(last['created_at']) },
    ...{ deviceId: String(last['device_id']), actions: [] },
    asks: messages
      .map((m) => asksOf(m.blocks))
      .filter((s) => s !== '')
      .join('\n'),
  };
}

/** What was asked while no app of the owner was open, and waits for them (R-704). */
export class Requests {
  readonly #h: () => Host;
  readonly #sessions: Sessions;
  readonly #attempts: Attempts;

  constructor(o: { host: () => Host; sessions: Sessions; attempts: Attempts }) {
    this.#h = o.host;
    this.#sessions = o.sessions;
    this.#attempts = o.attempts;
  }

  /** What this device may see: one out of a talk that is private to another device is not there. */
  list(r: Reader, deviceId: string): ClosedRequest[] {
    const sees = new Visibility(r, deviceId);
    return waiting(r, this.#h().clock.now())
      .filter((q) => sees.thread(q.threadId))
      .map(({ id, way, who, bot, asks, at, threadId, actions, deviceId }) => ({
        ...{ id, way, who, bot, asks, at, threadId, actions, deviceId },
      }));
  }

  /**
   * "It was me", proved in an open session over the very words. They are the owner's from now on, so what waits goes on when
   * the app has signed its sheets. Where none waits any more the owner has said it anew: a late yes is never too late.
   */
  mine(
    t: Tx,
    { id, deviceId, op, session }: { id: string; deviceId: string; op: string; session: SessionProof },
  ): { threadId: string; isNew: boolean } {
    const q = this.#find(t, id, deviceId);
    this.#sessions.proofOf(t, { deviceId, op, threadId: id, words: q.asks, session });
    const proof = `held:${session.id}`;
    this.#mark(t, q, proof);
    const isNew = q.actions.length === 0;
    if (isNew) {
      const blocks = q.messages.flatMap((m) => m.blocks);
      t.acceptOwnerMessage({ deviceId, clientOpId: op, threadId: q.threadId, blocks, proof });
    }
    this.tell(t);
    return { threadId: q.threadId, isNew };
  }

  /** "Not me". Whoever holds a device of the owner may say so: it takes something away and gives nothing. */
  notMe(t: Tx, id: string, deviceId: string): { threadId: string; ended: string[] } {
    const q = this.#find(t, id, deviceId);
    const ended = [...new Set(q.messages.map((m) => m.runId))].filter((run) => isAlone(t, run));
    this.#mark(t, q, `denied:${q.way}`);
    for (const action of q.actions) this.#h().port('signals').replaced(t, action);
    for (const run of ended) this.#h().port('linkedRuns').cancelIn(t, run, deviceId);
    this.#attempts.note(t, {
      ...{ kind: 'while_closed', way: q.way, who: q.who, deviceId: q.deviceId, asked: q.asks },
      ...{ messageId: q.id, done: 'You said that it was not you, so it was stopped.' },
    });
    this.tell(t);
    return { threadId: q.threadId, ended };
  }

  #find(t: Tx, id: string, deviceId: string): Request {
    const q = waiting(t, this.#h().clock.now()).find((x) => x.id === id);
    if (q === undefined || !new Visibility(t, deviceId).thread(q.threadId))
      throw new XinuError('conflict', 'this request does not wait any more');
    return q;
  }
  #mark(t: Tx, q: Request, proof: string): void {
    for (const m of q.messages) t.prepare('UPDATE messages SET proof = ? WHERE id = ?').run([proof, m.id]);
  }

  /** One notice says who, by which way and what, and counts. After a day it comes once more. */
  tell(t: Tx): void {
    const now = this.#h().clock.now();
    const all = waiting(t, now);
    const last = all.at(-1);
    if (last === undefined) {
      tell(t, WHILE_CLOSED, null);
      return;
    }
    const isLate = now - last.at >= DAY_MS;
    // Words out of a private talk stand in no card that every device shows.
    const said = last.isPrivate || last.asks === '' ? '' : `: “${short(last.asks)}”`;
    const by = `${last.who} asked ${BY[last.way]}${said}`;
    const end = 'Open it to say yes, or that it was not you.';
    const text =
      all.length === 1
        ? `While your app was closed, ${by}. ${isLate ? 'It still waits' : 'It waits'} for you. ${end}`
        : `${all.length} requests came while your app was closed and wait for you. The last one: ${by}. ${end}`;
    tell(t, WHILE_CLOSED, text, last.id, isLate ? last.at + DAY_MS : 0);
  }
}

/** Nothing that the owner has ordered since is in this run. */
const isAlone = (r: Reader, runId: string): boolean =>
  r
    .prepare(
      "SELECT 1 AS n FROM messages WHERE run_id = ? AND role = 'owner' AND proof GLOB 'session:*' LIMIT 1",
    )
    .get([runId]) === undefined;
