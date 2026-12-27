import type { CardRecord, Json, JsonObject } from '@xinu/proto';
import { audienceOfRun, showsAutomationLimit, showsFileOf } from '../engine/automation-visibility.ts';
import { XinuError } from '../errors.ts';
import { CALLED_BY, IS_GUEST } from '../store/guests.ts';
import { type EventRow, type SqlDriver, type Store, THREAD_OF_PROPOSAL } from '../store/index.ts';

type Reader = Pick<SqlDriver, 'prepare'>;
const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
const idIn = (o: Json | undefined, name: string): string | null => {
  const v = isObject(o) ? o[name] : undefined;
  return typeof v === 'string' ? v : null;
};

const THREAD_OF = {
  runId: 'SELECT thread_id AS id FROM runs WHERE id = ?',
  actionId: 'SELECT r.thread_id AS id FROM actions a JOIN runs r ON r.id = a.run_id WHERE a.id = ?',
  cardId: 'SELECT thread_id AS id FROM cards WHERE id = ?',
  draftId: 'SELECT thread_id AS id FROM drafts WHERE id = ?',
  messageId: 'SELECT thread_id AS id FROM messages WHERE id = ?',
  proposalId: `SELECT ${THREAD_OF_PROPOSAL} AS id FROM proposals WHERE id = ?`,
} as const;
type Ref = keyof typeof THREAD_OF;
const REFS = Object.keys(THREAD_OF) as Ref[];
/** Under these names a payload carries a whole row, which names its thread or its run itself. */
const ROWS = ['thread', 'message', 'card', 'task', 'proposal', 'lease'] as const;

/**
 * The one place that decides what a device may see of a thread that is private to another one (rule 34). Built for one
 * read or one commit: which threads are private never changes after they were made. It asks about each thread when it
 * is named and holds no list of them.
 */
export class Visibility {
  readonly #r: Reader;
  readonly #deviceId: string;
  #all: boolean | null = null;

  constructor(r: Reader, deviceId: string) {
    this.#r = r;
    this.#deviceId = deviceId;
  }

  /** True when nothing is private to another device, which is nearly always. */
  get all(): boolean {
    this.#all ??=
      this.#r
        .prepare('SELECT 1 FROM threads WHERE private_to IS NOT NULL AND private_to <> ? LIMIT 1')
        .get([this.#deviceId]) === undefined;
    return this.#all;
  }

  thread(id: string): boolean {
    if (this.all) return true;
    const row = this.#r
      .prepare('SELECT 1 FROM threads WHERE id = ? AND private_to IS NOT NULL AND private_to <> ?')
      .get([id, this.#deviceId]);
    return row === undefined;
  }

  card(c: CardRecord): boolean {
    return this.thread(c.threadId) && !this.#isKept(c as unknown as Json);
  }

  /** A notice about a device that was let in is for those that were there before it, and for no other (R-333). */
  #isKept(card: Json | undefined): boolean {
    const body = isObject(card) ? card['body'] : undefined;
    const about = isObject(body) ? body['device'] : undefined;
    const shownTo = isObject(about) ? about['shownTo'] : undefined;
    return Array.isArray(shownTo) && !shownTo.includes(this.#deviceId);
  }

  /** Whether a card that is open now is kept from this device. */
  get missesCards(): boolean {
    return (
      this.#r
        .prepare(
          `SELECT 1 FROM cards WHERE state = 'open' AND json_type(body, '$.device.shownTo') IS NOT NULL
             AND ? NOT IN (SELECT value FROM json_each(body, '$.device.shownTo')) LIMIT 1`,
        )
        .get([this.#deviceId]) !== undefined
    );
  }

  threadOf(ref: Ref, id: string): string | null {
    const row = this.#r.prepare(THREAD_OF[ref]).get([id]);
    return typeof row?.['id'] === 'string' ? row['id'] : null;
  }

  /** Whether a run, action, card, draft or message may be named by this device. */
  shows(ref: Ref, id: string): boolean {
    if (this.all) return true;
    const thread = this.threadOf(ref, id);
    return thread === null || this.thread(thread);
  }

  /** The question is stored first. Only its committed run, visible to this device, may be stopped from it. */
  besideRun(messageId: string, threadId: string): string | null {
    const run = this.#r
      .prepare(
        `SELECT g.id, g.thread_id FROM messages m JOIN runs g ON g.id = m.run_id
         WHERE m.id = ? AND m.thread_id = ? AND g.thread_id <> m.thread_id
           AND ${IS_GUEST} AND ${CALLED_BY} = m.id`,
      )
      .get([messageId, threadId]);
    return run !== undefined && this.thread(String(run['thread_id'])) ? String(run['id']) : null;
  }

  /** A mandate that a private talk asked for is told of on its device alone. */
  mandate(id: string): boolean {
    const row = this.#r
      .prepare('SELECT 1 FROM mandates WHERE id = ? AND private_to IS NOT NULL AND private_to <> ?')
      .get([id, this.#deviceId]);
    return row === undefined;
  }

  /** By all that a run is for: also one in a shared talk that a private one had asked for. */
  run(id: string): boolean {
    const its = audienceOfRun(this.#r, id);
    return typeof its === 'object' ? its.device === this.#deviceId : this.shows('runId', id);
  }

  /** One term of a mandate, or what was allowed for one task. */
  grant(id: string): boolean {
    const row = this.#r.prepare('SELECT mandate_id, run_id FROM grants WHERE id = ?').get([id]);
    const [mandate, run] = [row?.['mandate_id'], row?.['run_id']];
    return (
      (typeof mandate !== 'string' || this.mandate(mandate)) && (typeof run !== 'string' || this.run(run))
    );
  }

  /** A file of `home/`. That of private work is for its own device; `before`: with all that it has been. */
  file(path: string, o: { before?: boolean } = {}): boolean {
    return this.all || showsFileOf(this.#r, path, this.#deviceId, o);
  }

  /** The limit of an automation or of a mandate, by the scope in which it is told: that names it, and in no talk. */
  #limit(scope: string): boolean {
    const [, bot, slug] = /^automation:([^/:]+)\/([^/:]+):/.exec(scope) ?? [];
    if (bot !== undefined && slug !== undefined)
      return showsAutomationLimit(this.#r, bot, slug, this.#deviceId);
    const mandate = /(?:^|:)(mnd_[^:]+)/.exec(scope)?.[1];
    return mandate === undefined || this.mandate(mandate);
  }

  /** Whether a JSON object, an event's payload or the body of an audit row, is about a thread that is shown. */
  object(o: Json): boolean {
    if (this.all || !isObject(o)) return true;
    const thread = idIn(o, 'threadId');
    if (thread !== null && !this.thread(thread)) return false;
    const mandate = idIn(o, 'mandateId');
    if (mandate !== null && !this.mandate(mandate)) return false;
    const grant = idIn(o, 'grantId');
    if (grant !== null && !this.grant(grant)) return false;
    if (REFS.some((ref) => idIn(o, ref) !== null && !this.shows(ref, idIn(o, ref) ?? ''))) return false;
    return ROWS.every((name) => {
      const row = o[name];
      if (row === undefined) return true;
      if (name === 'thread' && !this.thread(idIn(row, 'id') ?? '')) return false;
      if (name === 'proposal' && !this.shows('proposalId', idIn(row, 'id') ?? '')) return false;
      return this.object(row);
    });
  }

  event(e: EventRow): boolean {
    // For every device but the one it is about, which would ask its own owner whether that was them.
    if (
      e.type === 'device.enrolled' &&
      isObject(e.payload) &&
      idIn(e.payload['device'], 'id') === this.#deviceId
    )
      return false;
    if (isObject(e.payload) && this.#isKept(e.payload['card'])) return false;
    if (e.type === 'home.changed' && !this.file(idIn(e.payload, 'path') ?? '')) return false;
    if (this.all) return true;
    if (e.type.startsWith('budget.') && !this.#limit(idIn(e.payload, 'scope') ?? '')) return false;
    return (e.threadId === undefined || this.thread(e.threadId)) && this.object(e.payload);
  }

  /** The keys of owner state that name a thread: `read:` and `unsent:`. */
  stateKey(key: string): boolean {
    const [, thread] = key.split(':');
    return thread === undefined || this.thread(thread);
  }
}

export const hidden = (what: string): never => {
  throw new XinuError('not_found', `no such ${what}`);
};

/** An event as this device gets it: whole, or `withheld` under the same `seq`. */
export function frameFor(e: EventRow, v: Visibility, store: Store, deviceId: string): Json {
  if (!v.event(e)) return { seq: e.seq, type: 'withheld', payload: {}, at: e.at };
  // On disk an owner event with a run id means Stop. Add the side run id only on the way to the apps,
  // for both live delivery and replay. Its original blocks stay in order with later edits.
  if (e.type === 'message.created' && e.threadId !== undefined && isObject(e.payload)) {
    const message = e.payload['message'];
    if (
      isObject(message) &&
      typeof message['id'] === 'string' &&
      message['beside'] === true &&
      message['runId'] === undefined
    ) {
      const runId = v.besideRun(message['id'], e.threadId);
      if (runId !== null) return { ...e, payload: { ...e.payload, message: { ...message, runId } } };
    }
  }
  // The stored counts are those of all threads. The present ones of this device stand in for them.
  if (e.type === 'inbox.changed' && (!v.all || v.missesCards))
    return { ...e, payload: { ...store.inbox(deviceId) } };
  return { ...e };
}
