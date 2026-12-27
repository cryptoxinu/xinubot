import type { ReadyAnswer, ReadyAutomation, ReadyDone, ReadyRequest, ReadyWhen } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { ownerZone } from '../../engine/zone.ts';
import { XinuError } from '../../errors.ts';
import { modeOf, names, primaryOf, spacesOf, toolsOf } from '../../policy/settings.ts';
import type { Tx } from '../../store/index.ts';
import type { Tool } from '../../tools/types.ts';
import { findCollection, maySee } from '../../trackers/rows.ts';
import { openable } from '../../web/fetch/pipeline.ts';
import type { Automation, AutomationId } from '../automation.ts';
import { inForce } from '../holds.ts';
import type { Parts } from '../parts.ts';
import type { Reminders } from '../reminders.ts';
import { type Stored, automationsWhere, findAutomation } from '../rows.ts';
import { findSource } from '../triggers/port.ts';
import type { Asked, Versions } from '../versions.ts';
import { whenWords } from '../words.ts';
import { DISK_ROOM, type Disk, roomNow } from './free-disk.ts';
import { IDEAS, type Idea } from './ideas.ts';
import type { Filled, Made } from './made.ts';

const ABOUT_CHARS = 200;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export interface ReadyParts {
  p: Parts;
  versions: Versions;
  reminders: Reminders;
  /** Every tool that there is. */
  tools: () => readonly Tool[];
  disk: Disk;
  hasWeb: () => boolean;
}
type Shows = (s: Stored) => boolean;
type Blanks = Pick<ReadyRequest, 'at' | 'day' | 'about'>;

const refuse = (what: string, field: string): never => {
  throw new XinuError('invalid_argument', what, { field });
};
const isDate = (text: string): boolean => {
  try {
    return /^\d{4}-\d{2}-\d{2}$/.test(text) && Temporal.PlainDate.from(text).toString() === text;
  } catch {
    return false;
  }
};

/** What is ready to be switched on: which of it can work for this bot now, and what becomes of one that is picked. */
export class Ready {
  readonly #o: ReadyParts;

  constructor(o: ReadyParts) {
    this.#o = o;
  }

  #usable(r: Reader, bot: string, space: string, wanted: readonly string[]): string[] {
    const own = toolsOf(r, bot);
    const tools = this.#o.tools();
    return wanted.filter((name) => {
      const [tool = '', op = ''] = name.split('.');
      if (tools.find((t) => t.name === tool)?.operations[op] === undefined) return false;
      if (own !== null && !names(own, tool, op)) return false;
      if (tool !== 'mail' && tool !== 'calendar') return true;
      return (
        r
          .prepare("SELECT 1 FROM accounts WHERE kind = ? AND space = ? AND state = 'ok' AND paused = 0")
          .get([tool, space]) !== undefined
      );
    });
  }
  /** Of a bot with several, the private one. */
  #space(r: Reader, bot: string): string {
    const all = spacesOf(r, bot);
    const space = all.includes('personal') ? 'personal' : all[0];
    if (space === undefined) throw new XinuError('not_found', 'this bot has no space');
    return space;
  }
  /** The first write creates the tracker with this bot among its writers. */
  #canSaveReceipts(r: Reader, bot: string, space: string): boolean {
    if (modeOf(r, bot) === 'read_only') return false;
    const c = findCollection(r, space, 'receipts');
    return c === null || (maySee(r, c, bot) && c.schema.writers.includes(bot));
  }
  #offered(r: Reader, bot: string): Idea[] {
    const space = this.#space(r, bot);
    const isPrimary = primaryOf(r) === bot;
    return IDEAS.filter(
      ({ web, needs = [], id }) =>
        (web !== true || (this.#o.hasWeb() && findSource('event:web') !== null)) &&
        (isPrimary || id !== 'morning-brief') &&
        (id !== 'receipts' || this.#canSaveReceipts(r, bot, space)) &&
        this.#usable(r, bot, space, needs).length === needs.length,
    );
  }

  /** The starter owns week-ahead. Keep the original name only for an existing template. */
  #slug(r: Reader, bot: string, id: string): string {
    if (id !== 'week-ahead') return id;
    const old = findAutomation(r, { bot, slug: id });
    return old?.provenance === 'template' ? id : 'ready-week-ahead';
  }

  /** `shows`: whether the device that asks may hear of this automation. */
  list(r: Reader, asked: string | undefined, shows: Shows): ReadyAnswer {
    const bot = asked ?? primaryOf(r);
    this.#requireBot(r, bot);
    const zone = ownerZone(r);
    const space = this.#space(r, bot);
    const active = "bot = ? AND space = ? AND enabled = 1 AND provenance = 'template'";
    const running = automationsWhere(r, active, [bot, space]).flatMap((s) => {
      if (s.holds.length > 0 || !shows(s)) return [];
      const a = inForce(this.#o.p, r, s);
      return a === null ? [] : [a];
    });
    const has = (i: Idea): Automation | undefined => {
      if (i.many === true) return undefined;
      const slug = this.#slug(r, bot, i.id);
      return running.find((a) => a.slug === slug);
    };
    return {
      ...{ bot, space },
      ready: this.#offered(r, bot).map((i): ReadyAutomation => {
        const on = has(i);
        return {
          ...{ id: i.id, title: i.title, line: i.line, when: i.when, cost: this.#cost(r, i, bot) },
          ...(i.about === undefined ? {} : { about: i.about }),
          ...(on === undefined ? {} : { on: { slug: on.slug, when: whenWords(on.trigger, zone, r) } }),
        };
      }),
    };
  }
  #requireBot(r: Reader, bot: string): void {
    if (this.#o.p.roster().find(r, bot)?.state !== 'active')
      throw new XinuError('not_found', 'there is no such bot at work', { bot });
  }
  /** Of one as it is offered: with the usual words, and a day that lies ahead where the owner names one. */
  #cost(r: Reader, i: Idea, bot: string): string {
    const now = this.#o.p.clock.now();
    const soon = Temporal.Instant.fromEpochMilliseconds(now)
      .toZonedDateTimeISO(ownerZone(r))
      .add({ days: 30 });
    const at = i.when.usual ?? soon.toPlainDate().toString();
    const made = i.make(this.#filled(r, i, bot, { at, about: i.about?.usual ?? i.about?.example ?? '' }));
    if ('reminders' in made) return 'No cost.';
    const cost = this.#o.versions.costLine(made.automation, bot);
    if (cost.monthMicroMax === 0) return 'No cost.';
    return `At most ${(cost.monthMicroMax / 1_000_000).toFixed(2)} USD a month.`;
  }

  #filled(r: Reader, i: Idea, bot: string, b: Blanks): Filled {
    const space = this.#space(r, bot);
    const slug =
      i.many === true
        ? `${i.id}-${this.#o.p.newId('occ').slice('occ_'.length).toLowerCase()}`
        : this.#slug(r, bot, i.id);
    return {
      ...{ at: this.#at(i.when, b.at), day: b.day ?? i.when.day ?? 0, about: this.#about(i, b.about) },
      ...{ slug, space, zone: ownerZone(r) },
      ...{
        now: this.#o.p.clock.now(),
        usable: (tools: readonly string[]) => this.#usable(r, bot, space, tools),
      },
    };
  }
  #at(when: ReadyWhen, at: string): string {
    const fits =
      when.kind === 'date'
        ? isDate(at)
        : when.kind === 'choice'
          ? when.options?.some((o) => o.value === at) === true
          : TIME.test(at);
    return fits ? at : refuse('say when, as it is asked', 'at');
  }
  #about(i: Idea, said: string | undefined): string {
    if (i.about === undefined) return '';
    const about = (said ?? '').replaceAll(/\s+/g, ' ').trim() || (i.about.usual ?? '');
    if (about === '' || about.length > ABOUT_CHARS)
      return refuse(`say about what, in at most ${ABOUT_CHARS} characters`, 'about');
    if (i.about.kind === 'link') {
      if (!/^https?:\/\/\S+$/i.test(about)) return refuse('give the whole address of the page', 'about');
      openable(about);
    }
    return about;
  }

  /** The one that was picked, as it would be. What is not offered to this bot now is not there. */
  #made(r: Reader, id: string, q: ReadyRequest): Made {
    this.#requireBot(r, q.bot);
    if (q.space !== this.#space(r, q.bot)) throw new XinuError('not_found', 'the space has changed');
    const idea = this.#offered(r, q.bot).find((i) => i.id === id);
    if (idea === undefined) throw new XinuError('not_found', 'this is not ready for that bot');
    return idea.make(this.#filled(r, idea, q.bot, q));
  }

  /** What the owner sees of it before it is on. Nothing is kept, and what a model does is asked for by the owner alone. */
  async show(id: string, q: ReadyRequest): Promise<ReadyDone> {
    const { p, reminders, disk } = this.#o;
    const read = <T>(fn: (r: Reader) => T): T => p.store().readTx(fn);
    const made = read((r) => this.#made(r, id, q));
    if ('reminders' in made)
      return {
        shown: read((r) =>
          made.reminders
            .map(({ text, when }) => {
              const { a } = reminders.plan(r, { bot: q.bot, space: q.space, text, when });
              return `“${text}” comes ${whenWords(a.trigger, ownerZone(r))}.`;
            })
            .join('\n'),
        ),
      };
    const { job, prompt, name } = made.automation;
    if (job?.runner === DISK_ROOM)
      return {
        shown: `${roomNow(await disk())}. It tells you once when less than ${String(job.params['leastGb'])} GB are left.`,
      };
    const page = made.addresses?.[0];
    if (page !== undefined) return { message: `Show me what “${name}” would check on ${page} just once.` };
    if (id === 'receipts')
      return {
        message: `Show me a table of receipts from my email over the last two days (${q.about?.trim() || 'all of them'}). Don’t save any rows.`,
      };
    return { message: `Do this once now, so that I can see what “${name}” would be like. ${prompt ?? ''}` };
  }

  /** One of this name that the owner made another way, or that this device may not hear of, is never written over. */
  #requireOwn(r: Reader, id: AutomationId, space: string, shows: Shows): void {
    const there = findAutomation(r, id);
    if (there !== null && (!shows(there) || there.space !== space || there.provenance !== 'template'))
      throw new XinuError('conflict', 'this bot has another automation of that name', { slug: id.slug });
  }

  /** Switches it on. What a model does waits for the signature of the owner, on the sheet that says all of it. */
  switchOn(t: Tx, id: string, q: ReadyRequest, from: Asked, shows: Shows): ReadyDone {
    const { versions, reminders } = this.#o;
    const made = this.#made(t, id, q);
    if ('reminders' in made) {
      const space = this.#space(t, q.bot);
      return {
        line: made.reminders
          .map(({ text, when }) => reminders.make(t, { space, text, when }, from).line)
          .join('\n'),
      };
    }
    const { automation: a, addresses = [] } = made;
    this.#requireOwn(t, { bot: q.bot, slug: a.slug }, q.space, shows);
    const given = addresses.map((url) => ({ url, from: 'owner' }));
    const done = versions.propose(t, a, { ...from, provenance: 'template', given });
    if (done.free) {
      // A free edit alone keeps a disabled version off. The owner asked to start this exact version.
      versions.enableAgain(t, done.ref, done.ref.digest);
      return { line: `“${a.name}” is on.` };
    }
    const waits = versions.waitingSheet(t, { bot: q.bot, slug: a.slug });
    if (waits === null) throw new Error('a version that needs a signature has no sheet');
    return { sheet: waits.sheet };
  }
}
