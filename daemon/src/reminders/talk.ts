import type { Reader } from '../engine/rows.ts';
import { ownerZone } from '../engine/zone.ts';
import { XinuError } from '../errors.ts';
import type { FirstMessage, HandlerAnswer, HandlerContext } from '../runtime/turn-handlers.ts';
import type { Asked } from '../scheduler/versions.ts';
import type { Tx } from '../store/index.ts';
import { NONE } from '../tools/labels.ts';
import { remindersStore } from '../tools/schedule/index.ts';
import { tellMade } from '../tools/schedule/notices.ts';
import type { ActsParts, ReminderActs } from './acts.ts';
import { type Act, actOf } from './changing.ts';
import type { Reading } from './form.ts';
import { grammar } from './grammar.ts';
import { type Meant, meant } from './which.ts';

interface Here extends FirstMessage {
  deviceId: string;
  now: number;
  zone: string;
}
type Of<K extends string> = Extract<Reading, Record<K, unknown>>;
type Write = ((t: Tx) => void) | null;

/** What the owner says about reminders, done by code with no request to a model (rule 21). Whatever is not sure is passed on. */
export class ReminderTalk {
  readonly #p: ActsParts;
  readonly #acts: ReminderActs;

  constructor(p: ActsParts, acts: ReminderActs) {
    this.#p = p;
    this.#acts = acts;
  }

  answer = (m: FirstMessage, ctx: HandlerContext): HandlerAnswer =>
    ctx.read((r) => {
      // Then they are made in the app of Apple and nowhere else (L19, rule 52).
      if (m.space === 'personal' && remindersStore(r) === 'apple') return 'pass';
      const deviceId = senderOf(r, m.id);
      const here: Here = { ...m, deviceId, now: this.#p.clock.now(), zone: ownerZone(r) };
      const said = grammar.read(m.words, here.now, here.zone, this.#acts.parts(), m.space);
      if (said === null || 'held' in said) return 'pass';
      const write =
        'form' in said
          ? this.#make(r, here, said)
          : 'parts' in said
            ? this.#acts.setPart(said.parts, here)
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

  #make(r: Reader, m: Here, said: Of<'form'>): Write {
    const made = this.#acts.wanted(said, m.space);
    // What the scheduler refuses, such as a password in the text, is for the model to say.
    if (made === null || !isAccepted(() => this.#p.reminders().plan(r, { ...made, bot: m.bot }))) return null;
    return (t) => {
      const said = { ctx: m, labels: NONE, text: made.text };
      tellMade(t, this.#p.clock, this.#acts.put(t, made, this.#asked(m)), said);
    };
  }
  #snooze(r: Reader, m: Here, { snooze }: Of<'snooze'>): Write {
    const [it] = meant(r, this.#p.reminders(), { last: true }, m);
    // "Thursday" answers a reminder only when one has just come.
    if (it?.firing === undefined || !('at' in snooze)) return null;
    return this.#does(r, m, it, { act: { do: 'snooze', until: snooze.at, firingId: it.firing.id } });
  }
  #change(r: Reader, m: Here, said: Of<'change'>): Write {
    const { change, ref, bare } = said;
    const [one, ...more] = meant(r, this.#p.reminders(), ref, m);
    if (one === undefined) return null;
    if (more.length > 0) return this.#acts.asks(r, [one, ...more], said, m);
    const it = this.#acts.inForce(r, one);
    const act = it === null ? null : actOf(change, bare, it, m);
    return act === null ? null : this.#does(r, m, one, { act, change, bare });
  }
  #does(r: Reader, m: Here, one: Meant, o: Parameters<ReminderActs['does']>[2] & { act: Act }): Write {
    const it = this.#acts.inForce(r, one);
    if (it === null) return null;
    return (t) =>
      this.#acts.tell(t, it.s, this.#acts.does(t, it, o, this.#asked(m)), {
        ...{ threadId: m.threadId, runId: m.runId },
      });
  }
}

const senderOf = (r: Reader, messageId: string): string =>
  String(r.prepare('SELECT device_id FROM messages WHERE id = ?').get([messageId])?.['device_id']);
function isAccepted(plan: () => unknown): boolean {
  try {
    plan();
    return true;
  } catch (e) {
    if (e instanceof XinuError) return false;
    throw e;
  }
}
