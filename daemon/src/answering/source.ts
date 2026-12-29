import type { Json, JsonObject } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { findMandate } from '../policy/mandates/rows.ts';
import type { Clock } from '../ports.ts';
import type { Trigger } from '../scheduler/automation.ts';
import type { Confirmed, Look, TriggerSource, Watch } from '../scheduler/triggers/port.ts';
import type { Store } from '../store/index.ts';
import { answeredUnder } from '../voices/answering.ts';
import { threadSource } from '../voices/ports.ts';
import type { Excerpt } from '../voices/types.ts';

type ByEvent = Extract<Trigger, { kind: 'event_source' }>;
type OfTalk = Watch<ByEvent>;

const EVERY_MINUTES = 2;
/** What a run is told of the conversation, at three characters a token: less than the 8,000 that an event may have. */
const TOKENS = 2000;
const MINUTE = 60_000;
/** An answer that came to nothing is tried again after so long each time, for whoever wrote still waits. */
const AGAIN_MS = [5 * MINUTE, 30 * MINUTE, 120 * MINUTE];

const mandateIn = ({ source }: ByEvent): string | null => {
  const id = source.type === 'registered' ? source.params['mandate'] : undefined;
  return typeof id === 'string' ? id : null;
};
/** An id of a mail can be any text of a stranger, so it is known by its digest. */
const keyOf = (id: string): string => `in:${sha256Hex(id).slice(0, 24)}`;

/**
 * Finds that somebody has written in a conversation that a bot answers on the owner's word, and that nobody has answered
 * yet. It keeps nothing of its own: what has been begun stands in the firings, and the conversation says the rest.
 */
export class ConversationSource implements TriggerSource<ByEvent> {
  readonly isExact = true;
  readonly #p: { store: () => Pick<Store, 'readTx'>; clock: Clock };
  constructor(p: { store: () => Pick<Store, 'readTx'>; clock: Clock }) {
    this.#p = p;
  }

  everyMinutes(): number {
    return EVERY_MINUTES;
  }
  check(_: Reader, { trigger }: OfTalk): void {
    if (mandateIn(trigger) === null)
      throw new XinuError(
        'invalid_argument',
        'work that answers a conversation begins with `keep_answering.start`, and the owner signs it',
        { field: 'trigger' },
      );
  }
  describe(r: Reader, trigger: ByEvent): string {
    const id = mandateIn(trigger);
    const purpose = id === null ? undefined : findMandate(r, id)?.purpose;
    return `when somebody writes in a conversation that it answers for you${purpose === undefined ? '' : `: “${purpose}”`}`;
  }

  async #read({ trigger }: OfTalk): Promise<Excerpt | null> {
    const id = mandateIn(trigger);
    const found = this.#p.store().readTx((r) => {
      const a = id === null ? null : answeredUnder(r, id);
      if (a === null || a.done === true) return null;
      const kind = r.prepare('SELECT kind FROM accounts WHERE id = ?').get([a.account])?.['kind'];
      return { ref: a.ref, source: typeof kind === 'string' ? threadSource(kind) : null };
    });
    if (found === null) return null;
    if (found.source === null)
      throw new XinuError('unsupported', 'nothing here can read this conversation now');
    return found.source.excerpt(found.ref, TOKENS, undefined, true);
  }

  async poll(w: OfTalk): Promise<Look> {
    const e = await this.#read(w);
    const nothing: Look = { firings: [], state: null };
    if (e === null || e.newest.own || e.newestIncomingId === null) return nothing;
    const key = this.#next(w, keyOf(e.newestIncomingId));
    return key === null ? nothing : { firings: [{ key, event: {}, labels: e.labels }], state: null };
  }
  /** Of a message that nobody has begun with, or whose answer came to nothing a while ago. Null: not now. */
  #next(w: OfTalk, key: string): string | null {
    const tried = this.#p.store().readTx((r) =>
      r
        .prepare(
          `SELECT trigger_key, state, ended_at FROM occurrences
           WHERE bot = ? AND automation = ? AND substr(trigger_key, 1, ?) = ? ORDER BY created_at, id`,
        )
        .all([w.bot, w.slug, this.#prefix(w, key).length, this.#prefix(w, key)]),
    );
    const last = tried.at(-1);
    if (last === undefined) return `${this.#prefix(w, key)}1`;
    const pause = AGAIN_MS[tried.length - 1];
    const isDue =
      last['state'] === 'failed' &&
      pause !== undefined &&
      this.#p.clock.now() - Number(last['ended_at']) >= pause;
    return isDue ? `${this.#prefix(w, key)}${tried.length + 1}` : null;
  }
  /** With the mandate: what an earlier word of the owner began is nothing to a new one. */
  #prefix({ trigger }: OfTalk, key: string): string {
    return `${key}:${(mandateIn(trigger) ?? '').slice(-8)}:`;
  }

  /** Right before the work: only what is still the newest and unanswered, with the conversation as it stands now. */
  async confirm(w: OfTalk, keys: readonly string[]): Promise<Confirmed> {
    const e = await this.#read(w);
    if (e === null || e.newest.own || e.newestIncomingId === null) return { keys: [] };
    const prefix = this.#prefix(w, keyOf(e.newestIncomingId));
    const [key] = keys.filter((k) => k.startsWith(prefix)).slice(-1);
    // Something newer has come meanwhile. The next look finds it, and one answer is for all of it.
    if (key === undefined) return { keys: [] };
    const event: JsonObject = {
      ...(e.subject === undefined ? {} : { subject: e.subject }),
      people: (e.answer?.people ?? []).map((p): Json => p.handle),
      conversation: e.text,
    };
    return { keys: [key], as: { [key]: event }, labels: e.labels };
  }
}
