import type { JsonObject, ReminderAnswer } from '@xinu/proto';
import { putNotice } from '../engine/health.ts';
import type { Reader } from '../engine/rows.ts';
import { ownerZone } from '../engine/zone.ts';
import { XinuError } from '../errors.ts';
import type { NoticeAct } from '../gateway/ports.ts';
import type { Clock } from '../ports.ts';
import type { FirstMessage, HandlerAnswer, HandlerContext } from '../runtime/turn-handlers.ts';
import { type Automation, isTimed } from '../scheduler/automation.ts';
import { inForce } from '../scheduler/holds.ts';
import { zoneOf } from '../scheduler/missed.ts';
import type { Parts } from '../scheduler/parts.ts';
import type { Reminders } from '../scheduler/reminders.ts';
import type { Stored } from '../scheduler/rows.ts';
import type { Asked } from '../scheduler/versions.ts';
import { timeWords } from '../scheduler/words.ts';
import type { Store, Tx } from '../store/index.ts';
import { NONE } from '../tools/labels.ts';
import { remindersStore } from '../tools/schedule/index.ts';
import { behind, remember, tellMade } from '../tools/schedule/notices.ts';
import { titleInShort } from '../vault/short.ts';
import { type Act, actOf } from './changing.ts';
import { DAYPARTS, partsOf } from './dayparts.ts';
import { type DayPart, type DayParts, PARTS, type Reading, type When } from './form.ts';
import { grammar } from './grammar.ts';
import { otherHalf } from './line.ts';
import { type Meant, REMINDER_CHANGED, meant } from './which.ts';

/** The hour of a part of the day was changed by the owner's own words. */
export const PART_CHANGED = 'daypart_changed';
const NAME_CHARS = 60;

export interface TalkParts extends Pick<Parts, 'home'> {
  clock: Clock;
  reminders: () => Reminders;
  /** Only the store itself reads what the owner has set. */
  store: () => Pick<Store, 'ownerState'>;
}
interface Here extends FirstMessage {
  deviceId: string;
  now: number;
  zone: string;
}
type Of<K extends string> = Extract<Reading, Record<K, unknown>>;

/** What the owner says about reminders, done by code with no request to a model (rule 21). Whatever is not sure is passed on. */
export class ReminderTalk {
  readonly #p: TalkParts;

  constructor(p: TalkParts) {
    this.#p = p;
  }

  answer = (m: FirstMessage, ctx: HandlerContext): HandlerAnswer =>
    ctx.read((r) => {
      // Then they are made in the app of Apple and nowhere else (L19, rule 52).
      if (remindersStore(r) === 'apple') return 'pass';
      const deviceId = senderOf(r, m.id);
      const here: Here = { ...m, deviceId, now: this.#p.clock.now(), zone: ownerZone(r) };
      const parts = this.#parts();
      const said = grammar.read(m.words, here.now, here.zone, parts, m.space);
      if (said === null || 'held' in said) return 'pass';
      const write =
        'form' in said
          ? this.#make(r, here, said)
          : 'parts' in said
            ? this.#setPart(here, parts, said.parts)
            : 'snooze' in said
              ? this.#snooze(r, here, said)
              : this.#change(r, here, said);
      if (write === null) return 'pass';
      return {
        handled: (t) => {
          write(t);
          return undefined;
        },
      };
    });
  readonly #asked = ({ bot, runId, threadId, deviceId }: Here): Asked => ({
    ...{ bot, by: 'owner', provenance: 'user', labels: NONE, given: [], runId, threadId, deviceId },
  });

  readonly #parts = (): DayParts => partsOf(this.#p.store().ownerState({ key: DAYPARTS })[0]?.value);

  // -- A new one

  #make(r: Reader, m: Here, { form, bare }: Of<'form'>): ((t: Tx) => void) | null {
    const when = asAsked(form.when);
    if (when === null || form.nag !== undefined) return null;
    const { clock, reminders } = this.#p;
    const made = { space: m.space, text: form.text, when };
    // What it refuses, such as a password in the text, is for the model to say.
    if (!isAccepted(() => reminders().plan(r, made))) return null;
    return (t) => {
      const answer: ReminderAnswer = reminders().make(t, made, this.#asked(m));
      const line =
        bare?.why === 'table' ? `${answer.line} ${hint(otherHalf(bare, '24h').time)}` : answer.line;
      tellMade(t, clock, { ...answer, line }, { ctx: m, labels: NONE });
    };
  }

  // -- One that is there

  #snooze(r: Reader, m: Here, { snooze }: Of<'snooze'>): ((t: Tx) => void) | null {
    const it = meant(r, this.#p.reminders(), { last: true }, m);
    // "Thursday" answers a reminder only when one has just come.
    if (it?.firing === undefined || !('at' in snooze)) return null;
    return this.#does(m, it, { do: 'snooze', until: snooze.at, firingId: it.firing.id });
  }
  #change(r: Reader, m: Here, { change, ref, bare }: Of<'change'>): ((t: Tx) => void) | null {
    const it = meant(r, this.#p.reminders(), ref, m);
    const a = it === null ? null : inForce(this.#p, r, it.s);
    if (it === null || a === null) return null;
    const act = actOf(change, bare, { ...it, a }, m);
    return act === null ? null : this.#does(m, it, act);
  }
  #does(m: Here, { s, reminder }: Meant, act: Act): (t: Tx) => void {
    const { deviceId } = m;
    const all = this.#p.reminders();
    return (t) => {
      switch (act.do) {
        case 'edit':
          all.edit(t, s, act.edit, this.#asked(m));
          break;
        case 'snooze':
          all.snooze(t, s, { firingId: act.firingId, until: act.until, deviceId });
          break;
        case 'done':
          all.done(t, s, act.firingId, deviceId);
          break;
        case 'remove':
          all.remove(t, s, deviceId);
      }
      const name = `“${titleInShort(reminder.text.replaceAll(/\s+/g, ' '), NAME_CHARS)}”`;
      const line = this.#line(name, act, all.answer(t, s), this.#zoneOf(t, s, m.zone));
      this.#tell(t, { s, line, runId: m.runId, threadId: m.threadId });
    };
  }
  #zoneOf(r: Reader, s: Stored, owner: string): string {
    const a: Automation | null = inForce(this.#p, r, s);
    return a !== null && isTimed(a.trigger) ? zoneOf(a.trigger, owner) : owner;
  }
  /** The reminder by its name, and when it comes now. */
  #line(name: string, act: Act, { nextAt }: ReminderAnswer, zone: string): string {
    const next = nextAt === undefined ? null : timeWords(nextAt, zone);
    if (act.do === 'remove') return `${name} is cancelled and will not come again.`;
    if (act.do === 'done')
      return next === null ? `${name} is done.` : `${name} is done for this time. The next is on ${next}.`;
    if (next === null) return `${name} is over.`;
    return act.do === 'snooze' ? `${name} comes again on ${next}.` : `${name} now comes on ${next}.`;
  }
  /** One line with Undo. The card knows which act it is about, so that it takes back no later one. */
  #tell(t: Tx, o: { s: Stored; line: string; threadId: string; runId: string }): void {
    const { s, line, threadId, runId } = o;
    const card = putNotice(t, {
      ...{ code: REMINDER_CHANGED, text: line, actions: ['undo', 'open'], threadId, runId, labels: s.labels },
    });
    remember(t, this.#p.clock, s, card, lastAct(t, s));
  }
  onUndo: NoticeAct = (t, card, action, c) => {
    onlyUndo(action);
    const id = behind(t, card.id);
    if (id === null) throw new XinuError('conflict', 'this is too old to be taken back');
    if (id.kept !== lastAct(t, id))
      throw new XinuError('conflict', 'this reminder was changed again since then');
    const { bot, slug } = id;
    const asked: Asked = { bot, by: 'owner', labels: NONE, given: [], deviceId: c.deviceId };
    this.#p.reminders().undo(t, { bot, slug }, asked);
  };

  // -- "Morning means 7 for me"

  #setPart(
    m: Here,
    now: DayParts,
    { times = {} as DayParts['times'] }: Partial<DayParts>,
  ): ((t: Tx) => void) | null {
    const part = PARTS.find((p) => times[p] !== undefined);
    if (part === undefined) return null;
    const [before, time] = [now.times[part], times[part]];
    return (t) => {
      putTime(t, now, { part, time }, m.deviceId);
      const text = `From now on “${part.replaceAll('_', ' ')}” means ${time}. Reminders that are set already stay as they are.`;
      const card = putNotice(t, {
        ...{ code: PART_CHANGED, text, actions: ['undo', 'ack'], threadId: m.threadId, runId: m.runId },
      });
      if (card !== null) keepBefore(t, card, { part, before, time }, m.now);
    };
  }
  onPartUndo: NoticeAct = (t, card, action, c) => {
    onlyUndo(action);
    const row = t
      .prepare('SELECT position FROM cursors WHERE account_id = ? AND stream = ?')
      .get([DAYPARTS, `card:${card.id}`]);
    if (row === undefined) throw new XinuError('conflict', 'this is too old to be taken back');
    const kept = JSON.parse(String(row['position'])) as { part: DayPart; before: string; time: string };
    const now = this.#parts();
    if (now.times[kept.part] !== kept.time)
      throw new XinuError('conflict', 'this hour was changed again since then');
    putTime(t, now, { part: kept.part, time: kept.before }, c.deviceId);
  };
}

const senderOf = (r: Reader, messageId: string): string =>
  String(r.prepare('SELECT device_id FROM messages WHERE id = ?').get([messageId])?.['device_id']);
const hint = (time: string): string => `If you meant ${time}, say “make it ${time}”.`;

/** As the scheduler takes it, or null for what it cannot keep yet. */
function asAsked(when: When): { at: string } | { every: string; until?: string } | null {
  if ('place' in when) return null;
  if ('at' in when) return { at: when.at };
  if (when.except !== undefined) return null;
  const [, year, month, day] = /;UNTIL=(\d{4})(\d\d)(\d\d)T235959$/.exec(when.every) ?? [];
  const every = when.every.replace(/;UNTIL=[^;]+$/, '');
  return { every, ...(year === undefined ? {} : { until: `${year}-${month}-${day}` }) };
}
function isAccepted(plan: () => unknown): boolean {
  try {
    plan();
    return true;
  } catch (e) {
    if (e instanceof XinuError) return false;
    throw e;
  }
}
function onlyUndo(action: string): void {
  if (action !== 'undo') throw new XinuError('unsupported', 'this notice has no such button');
}

/** What was last done with it, as the scheduler keeps it for its own way back. */
const lastAct = (t: Tx, { bot, slug }: { bot: string; slug: string }): string =>
  String(
    t
      .prepare("SELECT position FROM cursors WHERE account_id = ? AND stream = 'undo'")
      .get([`aut:${bot}/${slug}`])?.['position'] ?? '',
  );

export const putTime = (t: Tx, now: DayParts, o: { part: DayPart; time: string }, deviceId: string): void =>
  void t.putState({
    ...{ key: DAYPARTS, deviceId },
    value: { ...now, times: { ...now.times, [o.part]: o.time } } as unknown as JsonObject,
  });
const keepBefore = (t: Tx, cardId: string, kept: object, now: number): void =>
  void t
    .prepare('INSERT OR REPLACE INTO cursors (account_id, stream, position, created_at) VALUES (?, ?, ?, ?)')
    .run([DAYPARTS, `card:${cardId}`, JSON.stringify(kept), now]);
