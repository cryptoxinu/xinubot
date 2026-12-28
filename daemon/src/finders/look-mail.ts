import type { Account } from '../connections/types.ts';
import {
  type Head,
  type MailConnector,
  WasStopped,
  type Whole,
  needsOwner,
  ownOf,
} from '../connectors/mail/index.ts';
import { isKnown, sourceRef } from '../connectors/shared/handles.ts';
import { SPACES } from '../bots/names.ts';
import { dayOf, ownerZone } from '../engine/zone.ts';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import { registrable } from '../trackers/domains.ts';
import type { Finds } from './book.ts';
import { putFirstCard } from './first-look.ts';
import { type Read, asksForBefore, foundIn, hasArrived, isCancelled, isReceiptOf } from './kinds/mail.ts';
import { type Looked, keepLook, lookedAt } from './looked.ts';
import { findsWhere, openOf } from './rows.ts';
import type { Candidate, Find } from './types.ts';
import { dayWords } from './words.ts';

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
/** Mails read in one look: a mailbox takes that many questions, and nobody waits for it. */
const MOST_READ = 40;
const MOST_FIRST_READ = 100;
/** Of the first look, for each side of the mailbox: thirteen months, so that what comes once a year is among them. */
const FIRST_DAYS = 395;
const FIRST_SENT_DAYS = 30;
const MOST_FIRST = 400;
const MOST_FIRST_SENT = 100;
const MOST_SENT = 200;
const MOST_SEEN = 500;
/** Whoever waits is looked for outside of that conversation too, and again after so long. */
const CHECK_MS = 6 * HOUR;
const MOST_CHECKS = 20;
/** The owner has answered so often that how long they take says something. */
const LEAST_ANSWERS = 3;

export interface MailLookParts {
  clock: Clock;
  store: () => Store;
  log: () => Logger;
  finds: Finds;
  mail: () => MailConnector | null;
  /** Reads what the word lists do not know (L91d). */
  read?: (r: Read) => Promise<Candidate[]>;
}

/** Goes through what is new in the mail of the owner, by code and with no change to any of it. */
export class MailLook {
  readonly #p: MailLookParts;
  constructor(p: MailLookParts) {
    this.#p = p;
  }

  run = async (): Promise<void> => {
    const mail = this.#p.mail();
    if (mail === null) return;
    for (const space of SPACES)
      for (const a of mail.accounts(space)) {
        if (a.state !== 'ok' || a.paused) continue;
        try {
          await this.#account(mail, a);
        } catch (e) {
          // The owner gets one card for an account that needs them, from who keeps the accounts.
          if (!(e instanceof WasStopped) && !needsOwner(e))
            this.#p.log().error('finders.mail', e, { account: a.id });
        }
      }
  };

  async #account(mail: MailConnector, a: Account): Promise<void> {
    const now = this.#p.clock.now();
    const before = this.#p.store().readTx((r) => lookedAt(r, a.id));
    const looked = before === null ? await this.#begin(mail, a, now) : await this.#more(mail, a, before, now);
    // Kept before anything is read, so that nothing of a first look is told while it is on.
    if (before === null) this.#p.store().tx((t) => keepLook(t, a.id, looked, now));
    const some = looked.pending.slice(0, looked.first === undefined ? MOST_READ : MOST_FIRST_READ);
    const all: Whole[] = [];
    for (const id of some) {
      const w = await this.#whole(mail, a, id);
      if (w !== null && !w.draft && !w.spam) all.push(w);
    }
    all.sort((x, y) => x.date - y.date);
    for (const w of all) await this.#one(mail, a, w, looked.first !== undefined);
    const pending = looked.pending.slice(some.length);
    const seen = [...(looked.seen ?? []), ...some].slice(-MOST_SEEN);
    const { first, ...rest } = { ...looked, pending, seen };
    const isFirstOver = first !== undefined && pending.length === 0;
    if (first === undefined || isFirstOver) await this.#check(mail, a);
    this.#p.store().tx((t) => {
      const going =
        first === undefined || isFirstOver ? {} : { first: { ...first, read: first.read + some.length } };
      keepLook(t, a.id, { ...rest, ...going }, now);
      if (isFirstOver)
        putFirstCard(t, this.#p.finds, { a, read: first.read + some.length, now: this.#p.clock.now() });
    });
  }
  async #begin(mail: MailConnector, a: Account, now: number): Promise<Looked> {
    const after = dayOf(now - FIRST_DAYS * DAY, 'UTC').name;
    return mail.at(a, async (b, c) => {
      const position = await b.position(c);
      const heads: Head[] = (await b.search(c, { after }, MOST_FIRST)).filter(
        (h) => !h.sent && !h.draft && !h.away,
      );
      for await (const h of b.sentHeads(c, now - FIRST_SENT_DAYS * DAY, MOST_FIRST_SENT)) heads.push(h);
      const pending = [...new Set(heads.sort((x, y) => x.date - y.date).map((h) => h.id))];
      return { position, sentTo: now, at: now, pending, first: { read: 0, of: pending.length } };
    });
  }
  async #more(mail: MailConnector, a: Account, before: Looked, now: number): Promise<Looked> {
    return mail.at(a, async (b, c) => {
      const changes = await b.changes(c, before.position);
      const came = changes.lost
        ? { ids: (await b.inboxSince(c, before.at, MOST_FIRST)).ids, position: await b.position(c) }
        : changes;
      const sent: Head[] = [];
      // A little is seen twice: a service gives what was just sent a moment late, and one subject is one find.
      for await (const h of b.sentHeads(c, before.sentTo - HOUR, MOST_SENT)) sent.push(h);
      const seen = new Set(before.seen);
      const all = [...before.pending, ...came.ids, ...sent.toReversed().map((h) => h.id)];
      const pending = [...new Set(all)].filter((id) => !seen.has(id));
      const sentTo = Math.max(before.sentTo, ...sent.map((h) => h.date));
      return { ...before, position: came.position, sentTo, at: now, pending };
    });
  }
  async #whole(mail: MailConnector, a: Account, id: string): Promise<Whole | null> {
    try {
      return await mail.at(a, (b, c) => b.message(c, id));
    } catch (e) {
      // Moved or deleted since.
      if (e instanceof XinuError && e.code === 'not_found') return null;
      throw e;
    }
  }

  async #one(mail: MailConnector, a: Account, w: Whole, isFirst: boolean): Promise<void> {
    const m = mail.message(a, w);
    const { store, clock } = this.#p;
    const own = ownOf(a);
    const host = w.from?.handle.value.split('@').at(-1) ?? '';
    const domain = registrable(host);
    const isAsked = domain !== null && asksForBefore(w, m);
    const wasBefore = isAsked && (await this.#wasBefore(mail, a, w, domain));
    const read = store().readTx((r): Read => {
      const zone = ownerZone(r);
      const now = clock.now();
      const takes = w.from === null ? null : usual(answeredBefore(r, a.space, w.from.handle.value));
      return {
        ...{ w, m, own, now, zone, wasBefore, space: a.space, accountId: a.id },
        ...{ day: dayOf(w.date, zone).name, today: dayOf(now, zone).name },
        labels: {
          ...{ spaces: [a.space], private: true, untrusted: true },
          privateSources: [sourceRef(a.id, w.threadId)],
        },
        isKnown: (handle) => store().readTx((x) => isKnown(x, a.space, handle)),
        ...(takes === null ? {} : { takes }),
      };
    });
    try {
      const found = [
        ...foundIn(read),
        ...(isFirst || this.#p.read === undefined ? [] : await this.#p.read(read)),
      ];
      store().tx((t) => {
        this.#closes(t, read);
        for (const c of found) this.#offer(t, c);
      });
    } catch (e) {
      // One mail that nobody can read takes nothing from the others.
      this.#p.log().error('finders.mail_one', e, { account: a.id });
    }
  }
  /** Whether that domain has written before. A first bill from somebody is what a fraud looks like. */
  async #wasBefore(mail: MailConnector, a: Account, w: Whole, domain: string): Promise<boolean> {
    const before = dayOf(w.date, 'UTC').name;
    const heads = await mail.at(a, (b, c) => b.search(c, { from: domain, before }, 5));
    return heads.some(
      (h) => registrable(h.from?.handle.value.split('@').at(-1) ?? '') === domain && h.date < w.date,
    );
  }
  /** Of one conversation one question waits, on either side: a new one of the owner takes the place of the last. */
  #offer(t: Tx, c: Candidate): void {
    const isTalk = c.kind === 'no_answer' || c.kind === 'waits_for_you';
    const others = isTalk ? openOf(t, c.space, c.kind).filter((f) => isOf(f, c)) : [];
    if (c.kind === 'waits_for_you' && others.length > 0) return;
    const said = this.#p.finds.offer(t, c);
    if (said === 'made') for (const f of others) this.#p.finds.drop(t, f);
  }

  /** What this mail puts an end to. */
  #closes(t: Tx, r: Read): void {
    const { finds } = this.#p;
    const { w, space, accountId } = r;
    const when = dayWords(r.day, r.today);
    if (w.sent) {
      const to = new Set([...w.to, ...w.cc].map((p) => p.handle.value));
      for (const f of openOf(t, space, 'waits_for_you')) {
        const { handle = '', askedAt = 0, threadId } = f.fields;
        const isAnswer = to.has(handle) || (f.accountId === accountId && threadId === w.threadId);
        if (isAnswer && w.date > askedAt)
          finds.close(t, f, `You wrote to them on ${when}.`, { answeredMs: w.date - askedAt });
      }
      return;
    }
    if (!w.automatic && !r.own.includes(w.from?.handle.value ?? ''))
      for (const f of openOf(t, space, 'no_answer'))
        if (f.accountId === accountId && f.fields.threadId === w.threadId && w.date > (f.fields.askedAt ?? 0))
          finds.close(t, f, `${f.fields.who ?? 'Somebody'} answered on ${when}.`);
    const after = (f: Find): boolean => w.date > (f.fields.askedAt ?? 0);
    for (const f of openOf(t, space, 'bill').filter(after))
      if (isReceiptOf(r, f)) finds.close(t, f, `They wrote on ${when} that it is paid.`);
    for (const f of openOf(t, space, 'renewal').filter(after))
      if (isCancelled(r, f)) finds.close(t, f, `They wrote on ${when} that it is cancelled.`);
    for (const f of openOf(t, space, 'delivery').filter(after))
      if (hasArrived(r, f)) finds.close(t, f, `They wrote on ${when} that it was delivered.`);
  }

  /** Right before it is told, and later again: the answer can lie in another folder, or in another conversation. */
  async #check(mail: MailConnector, a: Account): Promise<void> {
    const { store, clock, finds } = this.#p;
    const now = clock.now();
    const due = store()
      .readTx((r) =>
        findsWhere(
          r,
          `account_id = ? AND kind IN ('waits_for_you', 'no_answer') AND state IN ('found', 'told', 'yes')
             AND shows_at <= ? ORDER BY shows_at, id`,
          [a.id, now + HOUR],
        ),
      )
      .filter((f) => now - (f.fields.checkedAt ?? 0) >= CHECK_MS)
      .slice(0, MOST_CHECKS);
    for (const f of due) {
      const { handle = '', askedAt = 0, threadId = '' } = f.fields;
      const answer = await mail.at(a, async (b, c) => {
        const thread = await b.thread(c, threadId, 30);
        const isIt = (h: Head): boolean =>
          h.date > askedAt && !h.automatic && (f.kind === 'waits_for_you' ? h.sent : !h.sent);
        const inside = thread.find(isIt);
        if (inside !== undefined) return inside;
        const heads =
          f.kind === 'waits_for_you'
            ? await b.sentTo(c, handle, askedAt, 5)
            : [await b.newestFrom(c, handle, askedAt)];
        return heads.find((h) => h !== null && h.date > askedAt && !h.automatic) ?? null;
      });
      store().tx((t) => {
        if (answer === null) finds.mark(t, f, { checkedAt: now });
        else if (f.kind === 'waits_for_you')
          finds.close(t, f, 'You have written to them since.', { answeredMs: answer.date - askedAt });
        else finds.close(t, f, `${f.fields.who ?? 'Somebody'} has written since.`);
      });
    }
  }
}
const isOf = (f: Find, c: Candidate): boolean =>
  f.accountId === (c.accountId ?? null) && f.fields.threadId === c.fields.threadId;
function answeredBefore(r: Pick<Tx, 'prepare'>, space: string, handle: string): number[] {
  return r
    .prepare(
      `SELECT json_extract(fields, '$.answeredMs') AS ms FROM finds WHERE space = ? AND kind = 'waits_for_you'
         AND state = 'closed' AND json_extract(fields, '$.handle') = ? AND ms IS NOT NULL ORDER BY ms`,
    )
    .all([space, handle])
    .map((x) => Number(x['ms']));
}
const usual = (all: readonly number[]): number | null =>
  all.length < LEAST_ANSWERS ? null : (all[Math.floor(all.length / 2)] ?? null);
