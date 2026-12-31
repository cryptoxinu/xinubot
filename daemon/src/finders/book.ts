import type { DigestCard, FindStateRequest, NoticedAct } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { dayOf, ownerZone } from '../engine/zone.ts';
import { XinuError } from '../errors.ts';
import { openThread } from '../gateway/open-thread.ts';
import type { Host } from '../host.ts';
import { idMaker } from '../ids.ts';
import { primaryOf, spacesOf } from '../policy/settings.ts';
import { MORNING as MORNING_CARD } from '../scheduler/brief.ts';
import { unionLabels } from '../store/tx.ts';
import type { Tx } from '../store/index.ts';
import { without } from '../voices/without.ts';
import { carrierFor } from './kinds/companies.ts';
import { takeBackDraft } from './drafts.ts';
import { isBeingLookedThrough } from './looked.ts';
import {
  type By,
  type Change,
  IS_OPEN,
  OPEN,
  changeFind,
  findsWhere,
  insertFind,
  isReady,
  lastOf,
  note,
  readFind,
  subjectOf,
} from './rows.ts';
import { type Able, cardOf } from './shown.ts';
import type { Candidate, Find, NoticedState, Prepared, Repair } from './types.ts';
import { FIND, MORNING, clockAt, daysApart, plusDays } from './words.ts';
import { putTogether, refreshGroups } from './together.ts';
import { NOTIFY, type Weighed, forgetOld, toldWorth, weigh } from './worth.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** What is over can be taken back for so long, and is forgotten after this. */
const UNDO_MS = 7 * DAY;
const KEPT_MS = 90 * DAY;
/** The talk in which the cards stand, one for each space, so that nothing of a mail comes into a talk of the owner. */
const TITLE = 'What I noticed';
const TALK = 'finders:talk';
/** After these the day of it counts, so it is said once more on that day. */
const HAS_A_DAY: ReadonlySet<Find['kind']> = new Set(['promise', 'bill', 'renewal', 'birthday', 'expiry']);
/** Of which one matter is told of by several mails. */
const ONE_THING: ReadonlySet<Find['kind']> = new Set(['bill', 'delivery']);
const PERHAPS = 'You have written to them since, so it may be done.';
/** So many holds at once, and so long one is kept that nobody asked about again. */
export const MOST_HOLDS = 6;
const HOLD_MS = 5 * DAY;

const over = (state: NoticedState): boolean => !OPEN.includes(state);
const gone = (what: string): never => {
  throw new XinuError('conflict', what);
};

/**
 * All that becomes of what was noticed, and the only way to write any of it. It sends, pays and deletes nothing: a card is put
 * into a talk, and whether it makes a sound is decided where that is decided for every card.
 */
export class Finds {
  readonly #h: Host;
  constructor(h: Host) {
    this.#h = h;
  }

  /** What can be prepared now. */
  able = (space: string): Able => ({
    draft: this.#h.optional('replyDrafts') !== null,
    remind: this.#h.optional('reminders') !== null,
    hold: (this.#h.optional('calendar')?.connector.accounts(space) ?? []).some(
      (a) => a.state === 'ok' && !a.paused,
    ),
  });

  /** One subject is one find, however often its source is read, and whatever the owner said of it stands. */
  offer(t: Tx, c: Candidate): 'made' | 'same' | 'over' {
    const now = this.#h.clock.now();
    if (c.endsAt <= now) return 'over';
    const [same] = findsWhere(t, 'space = ? AND subject = ?', [c.space, subjectOf(c)]);
    const before = same ?? sameMatter(t, c);
    if (before !== null) {
      if (
        same &&
        !over(same.state) &&
        (c.kind === 'promise' || c.kind === 'no_answer') &&
        c.accountId &&
        !same.from.some((s) => s.accountId === c.accountId)
      ) {
        this.#change(t, same, {
          labels: unionLabels(same.labels, c.labels),
          from: [...same.from, ...c.from].slice(0, 4),
        });
      }
      // A reminder of the bill, or the parcel comes on another day: the card says the newest.
      const isNewer =
        (c.fields.askedAt ?? 0) > (before.fields.askedAt ?? 0) &&
        c.clock !== undefined &&
        (c.kind !== 'bill' || c.fields.amount !== undefined);
      const number = c.fields.number;
      const shop =
        before.fields.shop ??
        (c.kind === 'delivery' && number
          ? [before.fields.domain, c.fields.domain].find((d) => d && !carrierFor(d, number))
          : undefined);
      if (!over(before.state) && isNewer && ONE_THING.has(c.kind))
        this.renew(t, before, shop ? { ...c, fields: { ...c.fields, shop } } : c);
      else if (shop && !before.fields.shop) this.mark(t, before, { shop });
      return 'same';
    }
    const f = insertFind(t, c, { id: idMaker(this.#h.clock)('fnd'), now });
    this.#say(t, f, 'found');
    return 'made';
  }
  /** What is now known of one that is open: a parcel comes on another day, a sheet has one more line. */
  renew(
    t: Tx,
    f: Find,
    c: Pick<Candidate, 'title' | 'why' | 'fields' | 'endsAt' | 'clock'> &
      Partial<Pick<Candidate, 'from' | 'labels'>>,
  ): void {
    const next: Change = {
      ...(c.labels ? { labels: unionLabels(f.labels, c.labels) } : {}),
      ...(c.from ? { from: c.from } : {}),
      title: c.title,
      why: c.why,
      // Whether they are a stranger is known anew each time.
      fields: { ...without(f.fields, 'isStranger'), ...c.fields },
      endsAt: c.endsAt,
    };
    if (c.clock !== undefined) next.clock = c.clock;
    const isSame = (Object.keys(next) as (keyof typeof next)[]).every(
      (k) => JSON.stringify(next[k]) === JSON.stringify(f[k as keyof Find]),
    );
    if (!isSame) this.#change(t, f, next);
  }
  /** Code saw that it is done. `why` says by what, and stands in Today for the rest of the day, with Undo. */
  close(t: Tx, f: Find, why: string, more: Partial<Find['fields']> = {}): void {
    if (over(f.state)) return;
    this.#end(t, { ...f, fields: { ...f.fields, ...more, closedBy: why } }, 'closed', { who: 'code' });
  }
  /** Something came since that may have settled it: it stays, it says so, and it is not heard any more. */
  doubt(t: Tx, f: Find): void {
    if (f.fields.perhaps === true) return;
    this.#change(t, f, { why: `${f.why} ${PERHAPS}`, fields: { ...f.fields, perhaps: true } });
  }
  uncertainReply(t: Tx, f: Find): void {
    const next = this.#change(t, f, {
      title: ((f.fields.who ?? 'They') + ' may have answered').slice(0, 200),
      why: 'A message came from the same address, but I could not verify the sender. Check the conversation.',
      fields: { ...f.fields, perhaps: true, checkedAt: this.#h.clock.now() },
    });
    refreshGroups(t, next, false);
  }
  /** It is of no use any more, and nobody needs to hear of that. */
  drop(t: Tx, f: Find): void {
    if (!over(f.state)) this.#end(t, f, 'ended', { who: 'code' });
  }

  /**
   * The owner wants none of it any more. What is open leaves, but for that to which they have said yes: its reminder or
   * its draft is theirs.
   */
  stop(t: Tx): void {
    t.prepare("DELETE FROM cursors WHERE stream='today.events'").run([]);
    t.prepare("DELETE FROM meta WHERE key LIKE 'eta:%'").run([]);
    for (const f of findsWhere(t, "state IN ('found', 'told')", [])) {
      if (f.state === 'found' || f.state === 'told')
        this.drop(t, { ...f, fields: { ...f.fields, pausedFrom: f.state } });
    }
  }
  resume(t: Tx): void {
    const now = this.#h.clock.now();
    for (const f of findsWhere(t, "state = 'ended' AND ends_at > ? AND fields ->> 'pausedFrom' IS NOT NULL", [
      now,
    ])) {
      const { pausedFrom: state, ...fields } = f.fields;
      if (state === undefined) continue;
      note(t, f, state, { who: 'code' }, now);
      const next = this.#change(t, f, { state, fields, overAt: null });
      this.#say(t, next, state);
    }
  }

  /** Tells what is due to be told, ends what is past, and forgets what is long over. */
  sweep(t: Tx): void {
    const now = this.#h.clock.now();
    for (const f of findsWhere(t, `${IS_OPEN} AND ends_at <= ?`, [now])) this.drop(t, f);
    const open = findsWhere(t, "state IN ('found', 'told') AND shows_at <= ? ORDER BY ends_at, id", [now]);
    // Until the first look at an account is over nothing of it is told one by one.
    const news = open.flatMap((f) => {
      const w = isReady(f) && !isBeingLookedThrough(t, f.accountId) ? this.#newsOf(t, f, now) : null;
      return w === null ? [] : [{ f, w }];
    });
    // The morning card names all that has this day, so nothing of it comes a second time beside it.
    const morning = this.#h.optional('brief')?.isNear(t) === true ? 'near' : inMorningCard(t, now);
    const rest = news.filter(({ f }) => {
      if (AT_ITS_TIME.has(f.kind) || morning === null) return true;
      if (morning === 'near') return false;
      if (!morning.has(f.id)) return true;
      this.toldTogether(t, f);
      return false;
    });
    // What comes at the same moment, as all that has this day does in the morning, is one message.
    for (const space of new Set(rest.map(({ f }) => f.space))) {
      const here = rest.filter(({ f }) => f.space === space);
      const [only, ...more] = here;
      if (only !== undefined && more.length === 0) this.#tell(t, only.f, only.w, now);
      else
        this.#tellAll(
          t,
          here.map(({ f }) => f),
          now,
        );
    }
    forgetOld(t, now - KEPT_MS, now);
    // That this was not right holds for good, so of these the matter is kept, and nothing that anybody wrote.
    t.prepare(
      `UPDATE finds SET title = '', why = '', quote = NULL, evidence = '[]', prepared = '[]',
         fields = json_patch('{}', json_object('threadId', fields ->> 'threadId', 'domain', fields ->> 'domain',
           'reference', fields ->> 'reference', 'day', fields ->> 'day', 'handle', fields ->> 'handle'))
       WHERE (state = 'not_right' OR kind = 'repeat') AND over_at < ? AND title <> ''`,
    ).run([now - KEPT_MS]);
  }
  /** Whether there is something to tell of it now, and how much it is worth. */
  #newsOf(t: Tx, f: Find, now: number): Weighed | null {
    const w = weigh(t, f, now);
    const { stage, worth, channel } = w;
    if (channel === 'row') {
      if (stage !== f.stage) changeFind(t, f.id, { stage, worth });
      return null;
    }
    const isLouder = channel === 'notify' && f.worth < NOTIFY;
    const isItsDay = stage === 'due' && f.stage !== 'due' && HAS_A_DAY.has(f.kind);
    if (f.toldAt !== null && !isLouder && !isItsDay) {
      if (stage !== f.stage) changeFind(t, f.id, { stage });
      return null;
    }
    return w;
  }
  #tell(t: Tx, f: Find, { stage, worth }: Weighed, now: number): void {
    const threadId = this.#talk(t, f.space);
    if (threadId === null) return;
    // Counted with what was learned only where that makes it louder: what makes it quieter is said where it is held back.
    const told = { ...f, stage, worth: toldWorth(t, f, worth, now) };
    this.#settleCard(t, f, 'superseded');
    const cardId = t.putCard({
      ...{ kind: 'find', threadId, createdBy: 'engine', labels: f.labels },
      body: cardOf(told, this.able(f.space)),
    });
    const change = { cardId, stage, worth: told.worth, toldAt: now, state: 'told' as const };
    if (f.state !== 'told') note(t, f, 'told', { who: 'code' }, now);
    changeFind(t, f.id, change);
    this.#say(t, { ...told, state: 'told' }, 'told');
  }
  /** Several at once are one card, with a line for each. What can be done with them stands in Today. */
  #tellAll(t: Tx, all: readonly Find[], now: number): void {
    const [first] = all;
    const threadId = first === undefined ? null : this.#talk(t, first.space);
    if (threadId === null) return;
    for (const f of all) this.toldTogether(t, f);
    const told = all.map((f) => readFind(t, f.id) ?? f);
    putTogether(t, { threadId, all: told, now });
  }
  /** Told by a card that is of several, and by one of its own only when more becomes of it. */
  toldTogether(t: Tx, f: Find, group?: string): void {
    const now = this.#h.clock.now();
    const { stage, worth } = weigh(t, f, now);
    this.#settleCard(t, f, 'superseded');
    const change = { stage, worth: toldWorth(t, f, worth, now), toldAt: now, cardId: null };
    if (f.state === 'found') note(t, f, 'told', { who: 'code' }, now);
    const state = f.state === 'found' ? ('told' as const) : f.state;
    this.#say(
      t,
      this.#change(t, f, {
        ...change,
        state,
        ...(group ? { fields: { ...f.fields, groups: [...(f.fields.groups ?? []), group] } } : {}),
      }),
      state,
    );
  }
  /** What a look has learned of it that nobody has to hear. */
  mark = (t: Tx, f: Find, fields: Partial<Find['fields']>): void =>
    changeFind(t, f.id, { fields: { ...f.fields, ...fields } });
  /** Null: no bot has that space, or the owner put that talk away. The rows of Today are there all the same. */
  #talk(t: Tx, space: string, isAnyway = false): string | null {
    const known = t
      .prepare('SELECT position FROM cursors WHERE account_id = ? AND stream = ?')
      .get([TALK, space]);
    if (known !== undefined) {
      const row = t.prepare('SELECT archived_at FROM threads WHERE id = ?').get([String(known['position'])]);
      if (row !== undefined)
        return isAnyway || row['archived_at'] === null ? String(known['position']) : null;
    }
    const bot = primaryOf(t);
    if (!spacesOf(t, bot).includes(space)) return null;
    const { id } = openThread(t, this.#h, { bot, space, title: TITLE }).thread;
    t.prepare('DELETE FROM cursors WHERE account_id = ? AND stream = ?').run([TALK, space]);
    t.prepare('INSERT INTO cursors (account_id, stream, position, created_at) VALUES (?, ?, ?, ?)').run([
      ...[TALK, space, id, this.#h.clock.now()],
    ]);
    return id;
  }
  /** For a card of its own that stands in that talk, as what the first look found. */
  talkOf = (t: Tx, space: string): string | null => this.#talk(t, space);
  /** For work that shows nothing there: that the owner put the talk away does not stand in its way. */
  anchorOf = (t: Tx, space: string): string | null => this.#talk(t, space, true);

  /** What the owner taps, or says to a bot. */
  act(
    t: Tx,
    id: string,
    { state, act, line }: Pick<FindStateRequest, 'state' | 'act' | 'line'>,
    by: By,
  ): { find: Find; threadId?: string } {
    const f = readFind(t, id);
    if (f === null) throw new XinuError('not_found', 'there is no such thing');
    if (state === 'undo') return { find: this.#undo(t, f, by) };
    if (over(f.state)) return gone('this is over');
    if (state === 'yes') {
      if (act === undefined) throw new XinuError('invalid_argument', 'say what to do', { field: 'act' });
      const repair = f.fields.repairs?.find((r) => r.line === line && r.act === act);
      if (
        f.kind === 'change' &&
        act !== 'done' &&
        (!repair || f.prepared.some((p) => p.line === line && p.hold?.state !== 'gone'))
      )
        return gone('That choice is no longer available.');
      return this.#yes(t, f, act, by, repair);
    }
    if (state === 'later') return { find: this.#later(t, f, by) };
    return { find: this.#end(t, state === 'not_right' ? this.#withoutPrepared(t, f, by) : f, state, by) };
  }
  #yes(t: Tx, f: Find, act: NoticedAct, by: By, repair?: Repair): { find: Find; threadId?: string } {
    if (f.kind === 'repeat') {
      if (f.state === 'yes') return gone('This already repeats.');
      if (act === 'done') return { find: this.#end(t, f, 'not_right', by) };
      if (act !== 'remind' || f.fields.repeat === undefined) return gone('Choose a routine first.');
    }
    if (act === 'done') return { find: this.#end(t, this.#withoutReminders(t, f, by), 'closed', by) };
    const made = { ...this.#prepare(t, f, act, by, repair), ...(repair ? { line: repair.line } : {}) };
    const now = this.#h.clock.now();
    note(t, f, 'yes', by, now);
    const next = this.#change(t, f, { state: 'yes', prepared: [...f.prepared, made] });
    this.#settleCard(t, next, 'resolved', by, true);
    this.#say(t, next, 'yes');
    return { find: next, ...(made.threadId === undefined ? {} : { threadId: made.threadId }) };
  }
  #prepare(t: Tx, f: Find, act: Exclude<NoticedAct, 'done'>, by: By, repair?: Repair): Prepared {
    const { space, fields } = f;
    const now = this.#h.clock.now();
    if (act === 'draft') {
      const replies = this.#h.optional('replyDrafts');
      const target = repair?.act === 'draft' ? repair : undefined;
      const { threadId: thread, messageId } = target ?? fields;
      const account = target?.account ?? fields.replyAccount ?? f.accountId;
      if (replies === null || thread === undefined || messageId === undefined || account === null)
        throw new XinuError('unsupported', 'nothing can be drafted for this');
      if (by.deviceId === undefined)
        throw new XinuError('unsupported', 'draft it yourself, with draft_message');
      const from = f.cardId === null ? '' : String(this.#threadOf(t, f.cardId));
      const { threadId } = replies.start(t, {
        ...{ bot: primaryOf(t), space, deviceId: by.deviceId, from },
        item: { channel: 'mail', account, threadId: thread, messageId },
      });
      return {
        kind: 'draft',
        text: target?.label ?? 'A draft is being written, in a talk of its own',
        threadId,
      };
    }
    if (act === 'hold') {
      if (!this.able(space).hold) throw new XinuError('unsupported', 'no calendar can be written to now');
      const held = findsWhere(t, `prepared LIKE '%"hold"%'`, []).flatMap((x) =>
        x.prepared.filter((p) => isKept(p)),
      );
      if (held.length >= MOST_HOLDS)
        return gone(`I hold ${MOST_HOLDS} times for you already. Let one of them go first.`);
      const key = `${f.id}:${f.prepared.length}:${now}`;
      return {
        kind: 'hold',
        text: repair?.label ?? 'Two free hours before then',
        hold: {
          state: 'wanted',
          key,
          until: now + HOLD_MS,
          ...(repair?.act === 'hold' ? { slot: repair.slot } : {}),
        },
      };
    }
    const reminders = this.#h.port('reminders');
    const bot = primaryOf(t);
    const routine = f.fields.repeat;
    const made = reminders.make(
      t,
      routine === undefined
        ? {
            space,
            text: repair?.act === 'remind' ? repair.text : f.title,
            when: {
              at: new Date(
                repair?.act === 'remind' ? now + HOUR : remindAt(f, now, ownerZone(t)),
              ).toISOString(),
            },
            ...(['bill', 'promise', 'waits_for_you', 'no_answer'].includes(f.kind)
              ? { doneWhen: { find_closed: f.id } }
              : {}),
          }
        : { space, text: routine.text, when: { every: routine.every, at: routine.at } },
      {
        ...{ bot, by: by.who === 'bot' ? 'bot' : 'owner', labels: f.labels, given: [] },
        ...(by.deviceId === undefined ? {} : { deviceId: by.deviceId }),
      },
    );
    return { kind: 'reminder', text: made.line.slice(0, 200), slug: made.slug, bot };
  }
  #later(t: Tx, f: Find, by: By): Find {
    const now = this.#h.clock.now();
    const at = nextMoment(now, ownerZone(t));
    if (at >= f.endsAt) return gone('Tomorrow is too late for this.');
    note(t, f, 'found', by, now);
    this.#settleCard(t, f, 'dismissed', by);
    const next = this.#change(t, f, {
      state: 'found',
      showsAt: at,
      cardId: null,
      toldAt: null,
      stage: 'found',
      worth: 0,
    });
    this.#say(t, next, 'found');
    return next;
  }
  /** As it was before the last thing that the owner or code did to it. */
  #undo(t: Tx, f: Find, by: By): Find {
    const now = this.#h.clock.now();
    const last = lastOf(t, f.id);
    if (
      f.fields.pausedFrom !== undefined ||
      last === null ||
      last.state !== f.state ||
      f.state === 'told' ||
      f.state === 'found'
    )
      return gone('there is nothing to take back');
    if (now - last.at > UNDO_MS) return gone('this is too old to be taken back');
    if (f.endsAt <= now) return gone('its time is over');
    const back = f.state === 'yes' || f.state === 'not_right' ? this.#withoutPrepared(t, f, by) : f;
    // A yes of which nothing is left asks once more.
    const to = last.before === 'yes' && !back.prepared.some((p) => isKept(p)) ? 'told' : last.before;
    note(t, f, to, by, now);
    const fields = without(back.fields, 'closedBy');
    const next = this.#change(t, { ...back, state: to }, { state: to, overAt: null, fields });
    if (f.state === 'closed') refreshGroups(t, next, false);
    this.#drawEnded(t, next, false);
    this.#say(t, next, next.state);
    return next;
  }

  /** Whatever was made for it goes in the same transaction. What the owner has sent or gone on with themself stays. */
  #withoutPrepared(t: Tx, f: Find, by: By): Find {
    const left = this.#withoutReminders(t, f, by);
    for (const p of left.prepared)
      if (p.kind === 'draft' && p.threadId !== undefined) takeBackDraft(t, this.#h, p.threadId);
    const prepared = left.prepared
      .filter((p) => p.kind === 'hold')
      .map((p): Prepared =>
        isKept(p) && p.hold !== undefined ? { ...p, hold: { ...p.hold, state: 'leaving' } } : p,
      );
    changeFind(t, f.id, { prepared });
    return { ...left, prepared };
  }
  #withoutReminders(t: Tx, f: Find, by: By): Find {
    const reminders = this.#h.optional('reminders');
    for (const { slug, bot } of f.prepared)
      if (slug !== undefined && bot !== undefined && reminders !== null) {
        const isThere = t
          .prepare('SELECT 1 AS n FROM automations WHERE bot = ? AND slug = ?')
          .get([bot, slug]);
        if (isThere !== undefined) reminders.remove(t, { bot, slug }, by.deviceId ?? null);
      }
    const prepared = f.prepared.filter((p) => p.kind !== 'reminder');
    if (prepared.length !== f.prepared.length) changeFind(t, f.id, { prepared });
    return { ...f, prepared };
  }

  #end(t: Tx, f: Find, state: 'closed' | 'ended' | 'not_right' | 'dismissed', by: By): Find {
    const now = this.#h.clock.now();
    note(t, f, state, by, now);
    // A routine belongs to the owner once accepted. Only Undo or an explicit rejection may end it.
    const keep = f.kind === 'change' && state === 'ended' && by.who === 'code';
    const left = !keep && by.who === 'code' && f.kind !== 'repeat' ? this.#withoutReminders(t, f, by) : f;
    const prepared = keep
      ? left.prepared
      : left.prepared.map((p): Prepared =>
          isKept(p) && p.hold !== undefined ? { ...p, hold: { ...p.hold, state: 'leaving' } } : p,
        );
    const cardState = state === 'ended' ? 'expired' : state === 'dismissed' ? 'dismissed' : 'resolved';
    const next = this.#change(t, left, { state, overAt: now, prepared, fields: left.fields });
    refreshGroups(t, next, true);
    if (by.who !== 'code') this.#drawEnded(t, next, true);
    this.#settleCard(t, next, cardState, by);
    this.#say(t, next, state);
    return next;
  }
  /** The row, and the card that shows it. */
  #change(t: Tx, f: Find, change: Change): Find {
    changeFind(t, f.id, change);
    const next = readFind(t, f.id) ?? f;
    if (next.cardId !== null && this.#isOpen(t, next.cardId))
      t.updateCard(next.cardId, { body: cardOf(next, this.able(next.space)), labels: next.labels });
    return next;
  }
  /** A card that has its answer keeps the way back for as long as there is one. */
  #drawEnded(t: Tx, f: Find, hasUndo: boolean): void {
    if (f.cardId === null || (!hasUndo && this.#isOpen(t, f.cardId))) return;
    const body = cardOf(f, this.able(f.space), true);
    t.updateCard(f.cardId, { body: hasUndo ? body : { ...body, more: [] } });
  }
  #settleCard(
    ...[t, f, state, by, stays]: [
      Tx,
      Find,
      'resolved' | 'expired' | 'dismissed' | 'superseded',
      By?,
      boolean?,
    ]
  ): void {
    // Something was prepared: the card stays, and shows what.
    if (stays === true || f.cardId === null || !this.#isOpen(t, f.cardId)) return;
    t.updateCard(f.cardId, state === 'resolved' ? { state, resolvedBy: by?.deviceId ?? null } : { state });
  }
  readonly #isOpen = (t: Tx, cardId: string): boolean =>
    t.prepare("SELECT 1 AS n FROM cards WHERE id = ? AND state = 'open'").get([cardId]) !== undefined;
  readonly #threadOf = (r: Reader, cardId: string): string =>
    String(r.prepare('SELECT thread_id FROM cards WHERE id = ?').get([cardId])?.['thread_id'] ?? '');
  /** Ids and a code alone: who hears of it reads the rest where it may. */
  #say(t: Tx, { id, space, cardId }: Find, state: NoticedState): void {
    const threadId = cardId === null ? '' : this.#threadOf(t, cardId);
    t.append({
      type: 'find.changed',
      ...(threadId === '' ? {} : { threadId }),
      payload: { findId: id, space, state },
    });
  }

  /** What a worker has to do with the calendar: put a hold in, or take it out again. */
  holds(r: Reader, now: number): { f: Find; p: Prepared; n: number }[] {
    return findsWhere(r, 'prepared LIKE \'%"hold"%\'', []).flatMap((f) =>
      f.prepared.flatMap((p, n) => {
        const isLate = p.hold?.state === 'held' && p.hold.until <= now;
        return p.hold?.state === 'wanted' || p.hold?.state === 'leaving' || isLate ? [{ f, p, n }] : [];
      }),
    );
  }
  /** What came of it. Nothing is written over a hold that the owner has let go meanwhile. */
  setHold(
    t: Tx,
    id: string,
    key: string,
    to: Partial<NonNullable<Prepared['hold']>>,
    text?: string,
  ): boolean {
    const f = readFind(t, id);
    if (f?.prepared.some((p) => p.hold?.key === key) !== true) return false;
    const prepared = f.prepared.map((p): Prepared => {
      if (p.hold?.key !== key) return p;
      const isLeaving = p.hold.state === 'leaving' && to.state === 'held';
      const hold = { ...p.hold, ...to, ...(isLeaving ? { state: 'leaving' as const } : {}) };
      return { ...p, hold, ...(text === undefined ? {} : { text }) };
    });
    this.#say(t, this.#change(t, f, { prepared }), f.state);
    return true;
  }
}
/** These are about an hour, and wait for no morning. */
const AT_ITS_TIME: ReadonlySet<Find['kind']> = new Set(['conflict', 'meeting', 'travel']);
/** What the morning card of this day has told. Null: there was none. */
function inMorningCard(r: Reader, now: number): ReadonlySet<string> | null {
  const row = r
    .prepare(
      `SELECT c.body FROM deliveries d JOIN cards c ON c.id = d.card_id
       WHERE d.delivered_at >= ? AND substr(d.dedupe_key, -length(?2)) = ?2 ORDER BY d.delivered_at DESC LIMIT 1`,
    )
    .get([dayOf(now, ownerZone(r)).from, MORNING_CARD]);
  if (row === undefined) return null;
  const { items = [] } = JSON.parse(String(row['body'])) as Partial<DigestCard>;
  return new Set(items.flatMap(({ source }) => (source.kind === FIND ? [source.ref] : [])));
}

const NEAR_DAYS = 20;
const OF_PEOPLE: ReadonlySet<Find['kind']> = new Set(['promise', 'waits_for_you', 'no_answer']);
/**
 * The same matter under another subject: a bill whose reminder names another day, a parcel that is put off. And what was
 * called wrong is not told again by the next mail of that conversation.
 */
function sameMatter(r: Reader, c: Candidate): Find | null {
  const { domain, reference, day, threadId } = c.fields;
  const all = findsWhere(
    r,
    "space = ? AND kind = ? AND (title <> '' OR state = 'not_right') ORDER BY created_at DESC, id DESC",
    [c.space, c.kind],
  );
  const isSameTalk = (f: Find): boolean =>
    threadId !== undefined && f.fields.threadId === threadId && f.accountId === (c.accountId ?? null);
  const isNear = (f: Find): boolean =>
    // The bill of the next month has the same number at many, and is another one.
    day === undefined || f.fields.day === undefined || Math.abs(daysApart(f.fields.day, day)) <= NEAR_DAYS;
  const isSameThing = (f: Find): boolean =>
    domain !== undefined && f.fields.domain === domain && f.fields.reference === reference && isNear(f);
  if (c.kind === 'delivery') {
    const number = c.fields.number;
    if (number && domain) {
      const matches = all.filter((f) => f.fields.number === number && isNear(f));
      const shop = matches.find(
        (f) => f.fields.shop === domain || (f.fields.domain === domain && !carrierFor(domain, number)),
      );
      if (shop) return shop;
      // A carrier can update the one matching order. A different shop cannot claim it.
      const [only] = matches;
      if (
        only &&
        matches.length === 1 &&
        (carrierFor(domain, number) || (!only.fields.shop && carrierFor(only.fields.domain ?? '', number)))
      )
        return only;
    }
    return (
      all.find(
        (f) =>
          domain !== undefined &&
          f.fields.domain === domain &&
          (!number || !f.fields.number) &&
          (reference === undefined ? isSameTalk(f) : isSameThing(f)),
      ) ?? null
    );
  }
  // Another day under the same number is another bill, unless it says itself that it is not, or the owner has.
  if (c.kind === 'bill')
    return reference === undefined
      ? null
      : (all.find((f) => (c.isAgain === true || f.state === 'not_right') && isSameThing(f)) ?? null);
  return OF_PEOPLE.has(c.kind) ? (all.find((f) => f.state === 'not_right' && isSameTalk(f)) ?? null) : null;
}

const isKept = ({ hold }: Prepared): boolean => hold?.state === 'wanted' || hold?.state === 'held';

/** When to remind of it: a little before its day, and never in the past. */
export function remindAt(f: Pick<Find, 'kind' | 'clock' | 'fields'>, now: number, zone: string): number {
  const today = dayOf(now, zone).name;
  const tomorrow = clockAt(plusDays(today, 1), MORNING, zone);
  if (f.clock === null) return tomorrow;
  const day = dayOf(f.clock, zone).name;
  const before = { bill: 1, renewal: 1, expiry: 14, conflict: 1 }[f.kind as string] ?? 0;
  const wanted = [plusDays(day, -before), day].map((d) => clockAt(d, MORNING, zone)).find((at) => at > now);
  if (wanted !== undefined) return wanted;
  return f.clock > now + HOUR || day === today ? now + HOUR : tomorrow;
}
/** This evening, or when that is near, tomorrow morning. */
function nextMoment(now: number, zone: string): number {
  const today = dayOf(now, zone).name;
  const evening = clockAt(today, 18, zone);
  return evening - now > 3 * HOUR ? evening : clockAt(plusDays(today, 1), MORNING, zone);
}
export { isReady } from './rows.ts';
