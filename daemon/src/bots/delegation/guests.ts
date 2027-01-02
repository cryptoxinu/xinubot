import type { Labels, MessageBlock } from '@xinu/proto';
import { intentOrNone } from '../../engine/intent.ts';
import { lastWords, answerOf, labelsOfRun } from './answer.ts';
import { type Reader, readRun, runsWhere } from '../../engine/rows.ts';
import type { Run } from '../../engine/types.ts';
import { XinuError } from '../../errors.ts';
import { FILE, ownSaid } from '../../runtime/input.ts';
import type { FirstMessage, HandlerAnswer, HandlerContext } from '../../runtime/turn-handlers.ts';
import { guestStep } from '../../store/guests.ts';
import type { Tx } from '../../store/index.ts';
import { unionLabels } from '../../store/tx.ts';
import type { Bot } from '../roster.ts';
import { type Lent, filesLent, notGiven } from './guest-files.ts';
import { MOST, modeBelow, requireRoom } from './limits.ts';
import { labelsOfCaller, nameOfBot, openThread, originOf, requireModel, say } from './links.ts';
import { calledIn } from './mentions.ts';
import type { DelegationParts } from './parts.ts';

const SECONDS = 300;
/** The models that a bot may use are looked up in this time. */
export const GUEST_MS = 2_000;

/** A message of the owner on its way into the store. `beside`: it is asked beside the work, whoever is to answer it. */
export interface Asking {
  threadId: string;
  deviceId: string;
  blocks: readonly MessageBlock[];
  beside: boolean;
}

/** Whom the owner calls, or why that one does not come. `getsFile`: a file comes along. */
type Called = { bot: Bot; getsFile: boolean } | { why: string };

/**
 * The owner calls another bot into a talk with @name (W44). Code sees it, so the bot of the talk is not asked and cannot
 * put it in its own words. The guest works in a thread of its own, can only read, and what it says last stands in the
 * talk under its own name. It is there for that one message: the next one is for the bot of the talk again.
 */
export class Guests {
  readonly #p: DelegationParts;
  readonly #isOn: () => boolean;

  constructor(p: DelegationParts, isOn: () => boolean) {
    this.#p = p;
    this.#isOn = isOn;
  }

  async first(m: FirstMessage, ctx: HandlerContext): Promise<HandlerAnswer> {
    if (!m.words.includes('@') || !this.#isOn()) return 'pass';
    const { called, labels } = ctx.read((r) => ({
      called: this.#called(r, m),
      labels: labelsOfCaller(r, { id: m.runId, space: m.space }),
    }));
    if (called.length === 0) return 'pass';
    const coming = await Promise.all(called.map((c) => this.#checked(c, m, labels)));
    return {
      handled: (t) => {
        this.#begin(t, m, coming);
      },
    };
  }

  /**
   * What answers a message beside the work (W35), or null: nothing is at work in its talk, or it is a word for that. The
   * run at work does not read it and is not stopped for it, and what answers it is a root of its own, so neither spends
   * the money of the other or ends with it. Another bot is called in the same way while the one of the talk is at work.
   */
  beside(r: Reader, m: Asking): ((t: Tx, messageId: string) => string) | null {
    if (!this.#isOn()) return null;
    const job = runsWhere(r, "thread_id = ? AND state IN ('queued', 'running', 'needs_owner')", [
      m.threadId,
    ]).toSorted((a, b) => Number(a.state === 'queued') - Number(b.state === 'queued'))[0];
    if (job === undefined) return null;
    const kind = r.prepare('SELECT kind FROM devices WHERE id = ?').get([m.deviceId])?.['kind'];
    const words = ownSaid(m.blocks, kind)?.words ?? '';
    const about = { id: '', words, threadId: m.threadId, runId: job.id, bot: job.bot, space: job.space };
    const called = words.includes('@') ? this.#called(r, about) : [];
    if (called.length === 0 && !m.beside) return null;
    return (t, messageId) => this.#aside(t, job, { ...about, id: messageId, hasFile: true }, called);
  }

  #aside(t: Tx, job: Run, m: FirstMessage, called: readonly Called[]): string {
    for (const c of called)
      if ('why' in c)
        t.putMessage({
          ...{ role: 'system', source: 'system', origin: 'system', threadId: m.threadId },
          blocks: [{ type: 'text', text: c.why }],
        });
    const coming = called.flatMap((c) => ('why' in c ? [] : [c.bot.slug]));
    // A message is answered in any case: when nobody else can come, by the bot of the talk.
    const [first = '', ...more] = (coming.length === 0 ? [job.bot] : coming).map((bot) =>
      this.#enters(t, m, job, { bot, budgetMicro: 0, beside: true }),
    );
    this.#p.log().info('delegation.beside', { run: job.id, by: [first, ...more].join(' ') });
    return first;
  }

  #called(r: Reader, m: FirstMessage): Called[] {
    const all = this.#p
      .roster()
      .all(r)
      .map((bot) => ({ bot, slug: bot.slug, name: bot.file?.name ?? bot.slug }));
    const called = calledIn(m.words, all).flatMap((same): Called[] => {
      const name = same[0]?.name ?? '';
      // Their own bot is there already.
      if (same.some(({ slug }) => slug === m.bot)) return [];
      const here = same.filter(({ bot }) => bot.state === 'active' && bot.rights.spaces.includes(m.space));
      const [one, ...more] = here;
      if (one !== undefined && more.length === 0)
        return [{ bot: one.bot, getsFile: this.#files(r, m, one.bot.slug).some((f) => f.why === null) }];
      if (one !== undefined)
        return [
          {
            why: `${here.length} bots are called ${name}. Write ${here.map((x) => `@${x.slug}`).join(' or ')}.`,
          },
        ];
      return same.every(({ bot }) => bot.state === 'archived')
        ? [{ why: `${name} is put away, so it cannot come into this talk. Bring it back first.` }]
        : [{ why: `${name} does not work in this space, so it cannot come into this talk.` }];
    });
    return called.length <= MOST.guests
      ? called
      : [{ why: `At most ${MOST.guests} bots can come into a talk at once. Call the others afterwards.` }];
  }

  #files = (r: Reader, m: FirstMessage, bot: string): Lent[] =>
    m.hasFile === true ? filesLent(this.#p, r, { messageId: m.id, bot, talk: readRun(r, m.runId) }) : [];

  /** No model of that bot may read what the talk holds: better said now than by a run that fails. */
  async #checked(c: Called, m: FirstMessage, labels: Labels): Promise<Called> {
    if ('why' in c) return c;
    try {
      const all = c.getsFile ? unionLabels(labels, FILE) : labels;
      await requireModel(this.#p, {
        ...{ role: 'talk', bot: c.bot.slug, space: m.space, labels: all, from: m },
      });
      return c;
    } catch (e) {
      if (!(e instanceof XinuError) || e.code !== 'provider_not_allowed') throw e;
      const name = c.bot.file?.name ?? c.bot.slug;
      return {
        why: `${name} has no model that may read this talk${c.getsFile ? ' with the file' : ''}, so it cannot come into it.`,
      };
    }
  }

  #begin(t: Tx, m: FirstMessage, coming: readonly Called[]): void {
    const p = this.#p;
    const run = readRun(t, m.runId);
    for (const c of coming) {
      const why = 'why' in c ? c.why : this.#comes(t, m, run, c.bot.slug);
      if (why === null) continue;
      t.putMessage({
        ...{ role: 'bot', source: 'bot', origin: 'system', threadId: m.threadId, runId: m.runId },
        blocks: [{ type: 'text', text: why }],
      });
    }
    p.log().info('delegation.called', { run: m.runId, bots: coming.length });
  }

  /** Null, or why it does not come after all. */
  #comes(t: Tx, m: FirstMessage, run: Run, bot: string): string | null {
    const p = this.#p;
    const name = nameOfBot(p, t, bot);
    requireRoom(t, run);
    // There is nobody else to pay for: the bot of the talk does nothing for this message.
    const budgetMicro = Math.floor(p.linked().left(t, run.id) / MOST.guests);
    if (budgetMicro <= 0) return `There is no money left for this, so ${name} was not called.`;
    this.#enters(t, m, run, { bot, budgetMicro, beside: false });
    return null;
  }

  /** Begins the run of a bot that answers in this talk from a thread of its own, and says so there. */
  #enters(
    t: Tx,
    m: FirstMessage,
    run: Run,
    { bot, budgetMicro, beside }: { bot: string; budgetMicro: number; beside: boolean },
  ): string {
    const p = this.#p;
    const name = nameOfBot(p, t, bot);
    const isOwn = bot === run.bot;
    const threadId = openThread(p, t, {
      ...{ bot, space: run.space, caller: run, labels: 'caller' },
      title: isOwn ? 'A question beside the work' : `Called into a talk with ${nameOfBot(p, t, run.bot)}`,
    });
    // The work beside which it is asked has a message of its own.
    const requestRef = beside ? `msg:${m.id}` : intentOrNone(t, run);
    const runId = p.linked().begin(t, {
      ...{ link: 'consult', from: run.id, stepId: guestStep(m.id, bot), threadId, bot, space: run.space },
      ...{
        mode: modeBelow(t, run.mode, bot),
        attended: beside || run.attended,
        budgetMicro,
        answers: 'call',
      },
      ...(beside ? { beside } : {}),
      deadlineAt: p.clock.now() + SECONDS * 1000,
      ...(requestRef === null ? {} : { requestRef }),
    });
    // Nothing of what the owner wrote is copied there, or it would stay when they have it forgotten here.
    const there = isOwn
      ? 'You asked something beside the work in another talk. Your question and the answer stand there.'
      : 'You called it into another talk by its name. What you wrote stands there.';
    say(p, t, { threadId, runId, text: there, origin: 'agent' });
    if (isOwn) return runId;
    const kept = this.#files(t, m, bot).flatMap((f) => (f.why === null ? [] : [notGiven(f, name)]));
    tell(t, run.threadId, runId, [`${name} was called into this talk.`, ...kept].join(' '));
    return runId;
  }
}

/** A line of code about a guest, in the talk. */
function tell(t: Tx, threadId: string, runId: string, text: string): void {
  t.putMessage({
    ...{ role: 'system', source: 'bot', origin: 'system', threadId, runId },
    blocks: [{ type: 'text', text }],
  });
}

/** In the transaction that ends the run of a guest: its words stand in the talk, or why there are none. */
export function guestEnded(p: DelegationParts, t: Tx, run: Run): void {
  if (run.parentId === undefined) return;
  const { threadId } = readRun(t, run.parentId);
  const a = answerOf(t, run.id, p.blob);
  if (a.state !== 'succeeded' || a.text === '') return tell(t, threadId, run.id, whyNot(p, t, run, a.state));
  // Whoever reads on in this talk reads its words, and all that they were made of.
  p.labels().inherit(t, threadId, run.threadId);
  p.labels().add(t, threadId, labelsOfRun(t, run), '');
  say(p, t, { threadId, runId: run.id, text: a.text, origin: originOf(a.labels) });
  if (a.truncated) {
    const name = nameOfBot(p, t, run.bot);
    tell(t, threadId, run.id, `${name} said more than fits here. All of it stands in its own talk.`);
  }
}

function whyNot(p: DelegationParts, r: Reader, run: Run, state: string): string {
  const name = nameOfBot(p, r, run.bot);
  if (state === 'cancelled') return `${name} was stopped before it had an answer.`;
  if (state === 'timeout') return `${name} took too long, so it was stopped before it had an answer.`;
  if (state === 'out_of_budget') return `${name} has used up the money for this before it had an answer.`;
  if (state !== 'failed') return `${name} had nothing to say to this.`;
  const said = r
    .prepare("SELECT 1 AS n FROM messages WHERE run_id = ? AND thread_id = ? AND role = 'bot' LIMIT 1")
    .get([run.id, run.threadId]);
  // Of a run that broke off in the middle, its half words are no reason.
  const why = said === undefined ? lastWords(r, run) : '';
  return `${name} could not answer.${why === '' ? '' : ` ${why}`}`;
}
