import type { Labels, NoticeAction } from '@xinu/proto';
import type { AccountHolds } from '../connections/parts.ts';
import { audienceOfThreads, isSameAudience } from '../engine/automation-visibility.ts';
import { noticeThread, putNotice } from '../engine/health.ts';
import { type Reader, meta } from '../engine/rows.ts';
import { ownerZone } from '../engine/zone.ts';
import { XinuError } from '../errors.ts';
import { findMandate } from '../policy/mandates/rows.ts';
import { Registry } from '../registry.ts';
import type { Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { NONE } from '../tools/labels.ts';
import {
  type Automation,
  type AutomationId,
  accountsOf,
  isTimed,
  nameOf,
  parseAutomation,
  fileOf,
} from './automation.ts';
import { isOpenThread, threadFor } from './delivery.ts';
import { nextFiring } from './missed.ts';
import { setNext, skipWaiting } from './occurrences.ts';
import type { Parts } from './parts.ts';
import { findTrigger, timesOf } from './registries.ts';
import { isOurs } from './right.ts';
import {
  DEVICE_REMOVED,
  type Hold,
  type HoldCause,
  type Stored,
  announce,
  audienceOf,
  automationsWhere,
  findAutomation,
  patchStored,
  readStored,
} from './rows.ts';

export type On = AutomationId | 'all' | { account: string };
/**
 * What keeps an automation from starting. Each part ends only the cause it set, and nothing starts while another stands
 * (rule 29).
 */
export interface Holds {
  add(t: Tx, on: On, cause: HoldCause): void;
  end(t: Tx, on: On, cause: HoldCause): void;
  /** What the owner calls this one. Null: there is none. */
  nameOf(r: Reader, id: AutomationId): string | null;
  /** A card about this one, where the owner hears of it. Its id; null when there is no thread for it. */
  tell(t: Tx, s: Stored, code: string, text: string, actions?: NoticeAction[]): string | null;
}

const words = new Registry<string, string>('words of a hold');
/** In `wire`: how the owner is told of a cause. One that ends in `:` stands for all that begin so. */
export const registerHoldWords = (cause: string, text: string): void => words.add(cause, text);
const WORDS: Readonly<Record<string, string>> = {
  owner: 'You paused it.',
  budget: 'It reached its budget twice.',
  restore: 'Xinu Bot was restored from a backup. Start it again to let it run.',
  unread: 'Its last three results were not opened. It goes on once you open one.',
  failures: 'It failed ten times in a row.',
  mandate: 'The mandate that it works under does not count any more.',
  check_failed: 'Its check failed, and so did the repair.',
  model: 'The model that was chosen for it is gone.',
  device: 'A device that was never yours made or changed it. Start it again only if you want it.',
  [DEVICE_REMOVED]: 'The device that it was for was removed.',
  'account:': 'One of its connections does not work or is paused.',
};
export function holdWords(cause: string): string {
  const prefix = `${cause.split(':', 1)[0] ?? ''}:`;
  return words.get(cause) ?? words.get(prefix) ?? WORDS[cause] ?? WORDS[prefix] ?? 'It is held.';
}

/** The cause that stands while this connection does not work. */
const ofAccount = (id: string): HoldCause => `account:${id}`;
export const isOfAccount = (cause: string): boolean => cause.startsWith('account:');
/** What Connections says of one of them, in its own transaction (L36, rule 23). */
export const accountHolds = (holds: Holds): AccountHolds => ({
  hold: (t, account) => holds.add(t, { account }, ofAccount(account)),
  release: (t, account) => holds.end(t, { account }, ofAccount(account)),
});

/** These need no card of their own: the owner did it, or hears of all that it holds at once. */
const ELSEWHERE: readonly string[] = ['owner', 'device', DEVICE_REMOVED];
export const HELD = 'automation_held';
const cardKey = (id: AutomationId): string => `held_card:${nameOf(id)}`;

/** The automation as it is in force: what `home/` holds, whatever lies on the disk. */
export function inForce(p: Pick<Parts, 'home'>, r: Reader, id: AutomationId): Automation | null {
  const text = p.home().view(r)?.read(fileOf(id)) ?? null;
  if (text === null) return null;
  try {
    return parseAutomation(text);
  } catch (e) {
    if (e instanceof XinuError) return null;
    throw e;
  }
}
/**
 * Where the owner is told of it: where it works or was asked for, else in a thread of its space, else in one of its own.
 * Of one that is private no other device is told, not even that there is one.
 */
export function tellIn(p: Parts, t: Tx, s: Stored): string {
  const its = audienceOf(t, s);
  const own = [s.threadId, s.originThread].find(
    (id) => id !== null && isOpenThread(t, id) && isSameAudience(audienceOfThreads(t, [id]), its),
  );
  const there = own ?? (its === 'space' ? noticeThread(t, [s.space]) : null);
  return there ?? threadFor(p, t, s, inForce(p, t, s) ?? { name: s.slug });
}

/** A rule for the home that set itself off again and again. */
export const LOOP = 'house_loop';
/** The house sets and ends these by itself, and says once how many rules stand still by them, and not a card for each. */
const OF_THE_HOUSE: readonly string[] = ['house_away', 'house_no_answer'];

/** Causes that end by nothing but the owner's word. */
export const WAITS_FOR_OWNER: readonly string[] = [
  'budget',
  'failures',
  'restore',
  'check_failed',
  'model',
  'device',
  LOOP,
];
/** Those that stand until the owner starts them, and whose card they have put away. */
export const waitingForOwner = (r: Reader): Stored[] =>
  automationsWhere(r, "enabled = 1 AND holds <> '[]'").filter((s) => {
    const card = meta(r, cardKey(s));
    return (
      s.holds.some((h) => WAITS_FOR_OWNER.includes(h.cause)) &&
      (card === null ||
        r.prepare("SELECT 1 AS n FROM cards WHERE id = ? AND state = 'open'").get([card]) === undefined)
    );
  });

const isMandateOver = (r: Reader, s: Stored): boolean => {
  const m = s.mandateId === null ? null : findMandate(r, s.mandateId);
  // The end of one that is private is told on its device alone, so shared work under it says it for itself.
  return m?.state === 'suspended' && m.why === 'time' && m.privateTo === undefined;
};

export class StoredHolds implements Holds {
  readonly #p: Parts;
  readonly #ended: () => void;

  /** `ended`: after the last hold of one ended, for it may be due. */
  constructor(p: Parts, ended: () => void) {
    this.#p = p;
    this.#ended = ended;
  }

  add(t: Tx, on: On, cause: HoldCause): void {
    for (const s of this.#those(t, on)) {
      if (s.holds.some((h) => h.cause === cause)) continue;
      this.#write(t, s, [...s.holds, { cause, since: this.#p.clock.now() }]);
    }
  }

  end(t: Tx, on: On, cause: HoldCause): void {
    // By the hold and not by what it names now: a version since may name another connection.
    const those =
      typeof on === 'object' && 'account' in on ? automationsWhere(t, "holds <> '[]'") : this.#those(t, on);
    for (const s of those) {
      const holds = s.holds.filter((h) => h.cause !== cause);
      if (holds.length === s.holds.length) continue;
      // Nobody knows what it did since the backup, so nothing of that time is made up for (rule 14).
      if (cause === 'restore') this.fromNow(t, s, 'restore');
      this.#write(t, s, holds);
      if (holds.length === 0) this.#ended();
    }
  }

  /** A connection that the version now in force does not name keeps it waiting no more. */
  endStrange(t: Tx, id: AutomationId, a: Automation): void {
    const named = accountsOf(a).map(ofAccount);
    for (const { cause } of readStored(t, id).holds)
      if (cause.startsWith(ofAccount('')) && !named.includes(cause)) this.end(t, id, cause);
  }

  nameOf(r: Reader, id: AutomationId): string | null {
    const s = findAutomation(r, id);
    return s === null ? null : (inForce(this.#p, r, s)?.name ?? s.slug);
  }

  /** `labels`: of what the text names beside the automation itself. A purge finds the card by them. */
  tell(
    t: Tx,
    s: Stored,
    code: string,
    text: string,
    actions: NoticeAction[] = ['open', 'ack'],
    labels: Labels = NONE,
  ): string | null {
    const own = { threadId: tellIn(this.#p, t, s), labels: unionLabels(s.labels, labels) };
    return putNotice(t, { code, text, actions, ...own });
  }

  /** Leaves out what was due up to now, and waits for the next time. */
  fromNow(t: Tx, s: Stored, reason: string): void {
    skipWaiting(this.#p, t, s, reason);
    const a = inForce(this.#p, t, s);
    if (a === null) return;
    if (isTimed(a.trigger))
      setNext(t, s, a, nextFiring(timesOf(a, a.trigger), ownerZone(t), this.#p.clock.now()));
    // A source begins again with what comes now: nobody knows what it has seen since the backup.
    else findTrigger(a.trigger.kind)?.arm(t, s, a.trigger, a);
  }

  #those(t: Tx, on: On): Stored[] {
    if (on === 'all') return automationsWhere(t, '1');
    if (!('account' in on)) return [findAutomation(t, on)].filter((s) => s !== null);
    return automationsWhere(t, '1').filter((s) => {
      const a = inForce(this.#p, t, s);
      return a !== null && accountsOf(a).includes(on.account);
    });
  }

  #write(t: Tx, s: Stored, holds: Hold[]): void {
    patchStored(t, s, { holds });
    announce(t, s);
    this.#tell(t, { ...s, holds });
  }

  /**
   * One card for each automation, which names all that stands. What the owner did themself needs none of its own, and
   * the end of a mandate is told for all of its work at once, as is what a device did that was never the owner's. Work of
   * a private talk is not named there, so it says so itself.
   */
  #tell(t: Tx, s: Stored): void {
    const key = cardKey(s);
    const there = meta(t, key);
    const isOpen =
      there !== null &&
      t.prepare("SELECT 1 AS n FROM cards WHERE id = ? AND state = 'open'").get([there]) !== undefined;
    const isToldThere = audienceOf(t, s) === 'space' && isMandateOver(t, s);
    const others = s.holds.filter(
      (h) => ![...ELSEWHERE, ...OF_THE_HOUSE].includes(h.cause) && !(h.cause === 'mandate' && isToldThere),
    );
    if (others.length === 0) {
      if (isOpen) t.updateCard(there, { state: 'superseded' });
      t.prepare('DELETE FROM meta WHERE key = ?').run([key]);
      return;
    }
    const a = inForce(this.#p, t, s);
    // Whatever it serves says so itself, with a button to go on.
    if (isOurs(a)) return;
    const name = a?.name ?? s.slug;
    const text = `“${name}” stands still. ${s.holds.map((h) => holdWords(h.cause)).join(' ')}`;
    if (isOpen) return void t.updateCard(there, { body: { code: HELD, text, actions: ['open', 'ack'] } });
    const threadId = tellIn(this.#p, t, s);
    const card = putNotice(t, { code: HELD, text, actions: ['open', 'ack'], threadId, labels: s.labels });
    t.prepare(
      `INSERT INTO meta (key, value, created_at) VALUES (?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    ).run([key, card, this.#p.clock.now()]);
  }
}
