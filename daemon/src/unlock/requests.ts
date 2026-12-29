import type { ClosedRequest, MessageBlock, NoticeCard, RequestWay, SessionProof } from '@xinu/proto';
import { type Audience, audienceOfRun, mayHear } from '../engine/automation-visibility.ts';
import { type Reader, isActive, readRun } from '../engine/rows.ts';
import type { Action } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import { Visibility } from '../gateway/private.ts';
import type { Host } from '../host.ts';
import { ASKED_WORDS, WHILE_CLOSED } from '../policy/closed-app.ts';
import { insideQuotes, outsideName } from '../policy/outside-name.ts';
import { isOwners } from '../voices/drafts.ts';
import { releaseHeld } from '../voices/ports.ts';
import { without } from '../voices/without.ts';
import { openOf, type Tx } from '../store/index.ts';
import { BY } from '../tries/attempts.ts';
import { LABELS, lastNotice, putSure, short, tell } from '../tries/notices.ts';
import type { Sessions } from './sessions.ts';

const DAY_MS = 24 * 60 * 60_000;

/** For the bot, before it reads the same words once more. */
const GO_ON =
  'The owner has said that what was asked here while their app was closed came from them. The work on it had ended before its end. ' +
  'Go on where it stopped: what is done already stays done and is not done again.';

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
  messages: { id: string; runId: string; blocks: MessageBlock[]; isTheirs: boolean }[];
  threadId: string;
  bot: string;
  audience: Audience;
  way: RequestWay;
  who: string;
  deviceId: string;
  at: number;
  asks: string;
  /** Those that have a sheet now. */
  actions: string[];
  drafts: string[];
  /** Order of receipt, independent of the clock. */
  n: number;
  isPutAway: boolean;
}

/**
 * From rows that are there anyway: nothing of a request is stored twice. It stands here until the owner has settled it, however
 * long that takes. After "It was me" that is when its sheets are signed, so whatever breaks off before is still seen.
 */
function waiting(r: Reader): Request[] {
  const acts = r
    .prepare(
      `SELECT id, run_id, state FROM actions INDEXED BY actions_while_closed
       WHERE decision LIKE '%"${WHILE_CLOSED}"%' ORDER BY rowid`,
    )
    .all();
  const found = new Map<string, { request: Request; last: string }>();
  const byRun = new Map<string, Request | null>();
  for (const act of acts) {
    const runId = String(act['run_id']);
    const request = byRun.get(runId) ?? requestOf(r, runId);
    byRun.set(runId, request);
    if (request === null) continue;
    const at = found.get(request.id) ?? { request, last: '' };
    at.request.audience = commonAudience(at.request.audience, request.audience);
    at.last = String(act['state']);
    if (at.last === 'proposed') at.request.actions.push(String(act['id']));
    found.set(request.id, at);
  }
  // Sending a draft can stop before a sheet is made. Only the revision the bot left can still go.
  const drafts = r
    .prepare(
      "SELECT id, run_id FROM drafts WHERE state = 'open' AND action_id IS NULL AND context ->> '$.toGo.closed' = rev AND context ->> '$.untouched' = 1 AND context ->> '$.touched' IS NOT 1",
    )
    .all();
  for (const d of drafts) {
    const runId = String(d['run_id']);
    const request = byRun.get(runId) ?? requestOf(r, runId);
    if (request === null || request.messages.every((m) => m.isTheirs)) continue;
    const at = found.get(request.id) ?? { request, last: '' };
    at.request.audience = commonAudience(at.request.audience, request.audience);
    at.request.drafts.push(String(d['id']));
    found.set(request.id, at);
  }
  return [...found.values()]
    .filter(
      ({ request, last }) =>
        request.actions.length > 0 || request.drafts.length > 0 || isLeftOver(request, last),
    )
    .map(({ request }) => request)
    .sort((a, b) => a.n - b.n);
}
// A request can cover work in several talks. A device has to see all of it to answer.
const commonAudience = (a: Audience, b: Audience): Audience =>
  a === 'space' ? b : mayHear(a, b) ? a : 'nobody';

/** The owner has put the talk away in which it was asked, and nothing of it is at work. */
const isOver = (q: Request): boolean => q.isPutAway && q.actions.length === 0;
/** Its work ended before anybody answered. */
const isLeftOver = ({ messages }: Request, last: string): boolean =>
  ['expired', 'superseded'].includes(last) && messages.some((m) => !m.isTheirs);

function requestOf(r: Reader, runId: string): Request | null {
  const rows = r
    .prepare(
      `SELECT m.id, m.n, m.run_id, m.blocks, m.proof, m.created_at, m.thread_id, m.device_id, d.name, h.bot, h.archived_at, h.private_to
       FROM messages m JOIN threads h ON h.id = m.thread_id LEFT JOIN devices d ON d.id = m.device_id
       WHERE m.id IN (${ASKED_WORDS}) ORDER BY m.n`,
    )
    .all([runId]);
  const last = rows.at(-1);
  if (last === undefined) return null;
  const messages = rows.map((m) => ({
    ...{ id: String(m['id']), runId: String(m['run_id']) },
    blocks: JSON.parse(String(m['blocks'])) as MessageBlock[],
    isTheirs: String(m['proof']).startsWith('held:'),
  }));
  return {
    ...{ id: String(last['id']), messages, threadId: String(last['thread_id']), bot: String(last['bot']) },
    audience: rows.reduce<Audience>(
      (current, m) =>
        typeof m['private_to'] === 'string' ? commonAudience(current, { device: m['private_to'] }) : current,
      audienceOfRun(r, runId),
    ),
    who: String(last['name'] ?? 'A device'),
    ...{
      way: (String(last['proof']).split(':').at(-1) ?? 'app') as RequestWay,
      at: Number(last['created_at']),
    },
    ...{
      deviceId: String(last['device_id']),
      actions: [],
      drafts: [],
      n: Number(last['n']),
      isPutAway: last['archived_at'] !== null,
    },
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

  constructor(o: { host: () => Host; sessions: Sessions }) {
    this.#h = o.host;
    this.#sessions = o.sessions;
  }

  /** What this device may see: one out of a talk that is private to another device is not there. */
  list(r: Reader, deviceId: string): ClosedRequest[] {
    const sees = new Visibility(r, deviceId);
    return waiting(r)
      .filter((q) => !isOver(q) && sees.thread(q.threadId) && mayHear({ device: deviceId }, q.audience))
      .map(({ id, way, who, bot, asks, at, threadId, actions, deviceId }) => ({
        ...{ id, way, who, bot, asks, at, threadId, actions, deviceId },
      }));
  }

  /** The sheet of a request waits as long as the request: a day more, each time that its time is over. */
  laterEnd(t: Tx, a: Action): number | null {
    const isOurs = a.decision.rules.some((r) => r.ruleId === WHILE_CLOSED) && requestOf(t, a.runId) !== null;
    return isOurs ? this.#h().clock.now() + DAY_MS : null;
  }

  /**
   * "It was me", proved in an open session over the very words. They are the owner's from now on, so what waits goes on when
   * the app has signed its sheets, and until then the request stands here. It can be said again. Where the work has ended, as
   * by a way back or a "stop", the same words are read once more: what was done by them is done and is not done again.
   */
  mine(
    t: Tx,
    { id, deviceId, op, session }: { id: string; deviceId: string; op: string; session: SessionProof },
  ): { threadId: string; isNew: boolean } {
    const q = this.#find(t, id, deviceId);
    this.#sessions.proofOf(t, { deviceId, op, threadId: id, words: q.asks, session });
    for (const m of q.messages) if (!m.isTheirs) t.answerClosed(m.id, `held:${session.id}:${q.way}`);
    this.#drafts(t, q, true);
    const isNew = q.actions.length === 0 && q.drafts.length === 0;
    if (isNew) {
      const last = q.messages.at(-1);
      if (last !== undefined && !isActive(readRun(t, last.runId).state)) {
        const next = this.#h().port('signals').goOn(t, last.runId);
        if ('runId' in next) {
          this.tell(t);
          return { threadId: q.threadId, isNew };
        }
        if (next.not === 'unknown')
          throw new XinuError('outcome_unknown', 'Check whether the last step took effect first');
      }
      t.putMessage({
        ...{ threadId: q.threadId, role: 'system', source: 'system', origin: 'system' },
        blocks: [{ type: 'text', text: GO_ON }],
      });
      for (const m of q.messages) t.readAgain(m.id, { starts: true, why: 'closed' });
    }
    this.tell(t);
    return { threadId: q.threadId, isNew };
  }

  /** Release the unchanged drafts through the usual policy check, or leave them for manual review. */
  #drafts(t: Tx, q: Request, mine: boolean): void {
    if (q.drafts.length === 0) return;
    const drafts = this.#h().port('drafts');
    for (const id of q.drafts) {
      const d = drafts.read(t, id);
      if (d.context.toGo?.closed !== d.rev || isOwners(d)) continue;
      const context = mine
        ? { ...d.context, toGo: { since: this.#h().clock.now(), held: true as const } }
        : without(d.context, 'toGo');
      drafts.save(t, { ...d, context });
    }
    if (mine) openOf(t).afterCommit.push(releaseHeld);
  }

  /** "Not me". Whoever holds a device of the owner may say so: it takes something away and gives nothing. */
  notMe(t: Tx, id: string, deviceId: string): { threadId: string; ended: string[] } {
    const q = this.#find(t, id, deviceId);
    const ended = [...new Set(q.messages.map((m) => m.runId))].filter((run) => isAlone(t, run));
    for (const m of q.messages) t.answerClosed(m.id, `denied:${q.way}`);
    this.#drafts(t, q, false);
    for (const action of q.actions) this.#h().port('signals').replaced(t, action);
    for (const run of ended) this.#h().port('linkedRuns').cancelIn(t, run, deviceId);
    this.#h()
      .optional('ownerAttempts')
      ?.note(t, {
        ...{ kind: 'while_closed', way: q.way, who: q.who, deviceId: q.deviceId, asked: q.asks },
        ...{ messageId: q.id, done: 'You said that it was not you, so it was stopped.' },
      });
    this.tell(t);
    return { threadId: q.threadId, ended };
  }

  #find(t: Tx, id: string, deviceId: string): Request {
    const q = waiting(t).find((x) => x.id === id && !isOver(x));
    if (
      q === undefined ||
      !new Visibility(t, deviceId).thread(q.threadId) ||
      !mayHear({ device: deviceId }, q.audience)
    )
      throw new XinuError('conflict', 'this request does not wait any more');
    return q;
  }

  /** What has no meaning any more goes from the list, and one line says so. */
  #endOver(t: Tx, all: readonly Request[]): Request[] {
    for (const q of all.filter(isOver)) {
      for (const m of q.messages) t.answerClosed(m.id, `over:${q.way}`);
      this.#drafts(t, q, false);
      const text = `${byWhom(q)}. You have put that talk away, so nothing more is done about it.`;
      // What it quotes goes with the message in a purge.
      const opens = { place: 'closed_requests' as const, id: q.id };
      putSure(t, this.#h(), { code: 'closed_request_over', text, labels: LABELS, opens });
    }
    return all.filter((q) => !isOver(q));
  }

  /** One notice says who, by which way and what, and counts. After a day it comes once more. */
  tell(t: Tx): void {
    const now = this.#h().clock.now();
    const all = this.#endOver(t, waiting(t));
    const last = all.at(-1);
    if (last === undefined) {
      tell(t, this.#h(), WHILE_CLOSED, null);
      return;
    }
    // The same notice can be updated many times before "Got it". Its link names the last request shown.
    const before = lastNotice(t, WHILE_CLOSED);
    if (before?.isPutAway === true) {
      const { opens } = JSON.parse(before.body) as NoticeCard;
      const shown = t.prepare('SELECT n FROM messages WHERE id = ?').get([opens?.id ?? '']);
      if (shown !== undefined && last.n <= Number(shown['n'])) return;
    }
    const isLate = now - last.at >= DAY_MS;
    const by = byWhom(last);
    const end = 'Open it to say yes, or that it was not you.';
    const text =
      all.length === 1
        ? `While your app was closed, ${by}. ${isLate ? 'It still waits' : 'It waits'} for you. ${end}`
        : `${all.length} requests came while your app was closed and wait for you. The last one: ${by}. ${end}`;
    tell(t, this.#h(), WHILE_CLOSED, text, { id: last.id, since: isLate ? last.at + DAY_MS : 0 });
  }
}

const byWhom = ({ who, way, asks, audience }: Request): string => {
  // Words out of a private talk stand in no card that every device shows.
  const said = audience !== 'space' || asks === '' ? '' : `: “${insideQuotes(short(asks))}”`;
  return `${outsideName(who)} asked ${BY[way]}${said}`;
};

/** Nothing that the owner has ordered since is in this run. */
const isAlone = (r: Reader, runId: string): boolean =>
  r
    .prepare(
      "SELECT 1 AS n FROM messages WHERE run_id = ? AND role = 'owner' AND proof GLOB 'session:*' LIMIT 1",
    )
    .get([runId]) === undefined;
