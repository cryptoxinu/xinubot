import type { CardRecord, Json, JsonObject, MessageRecord } from '@xinu/proto';
import { putNotice } from '../engine/health.ts';
import { HEAD, type Reader, findRun, isOwnersTurn, isPaused } from '../engine/rows.ts';
import type { LinkedRunsPort } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import { putQuestion } from '../gateway/asked.ts';
import { IN_HAND, isInTheirHand } from '../gateway/owner-act.ts';
import type { QuestionKind } from '../gateway/ports.ts';
import { Visibility } from '../gateway/private.ts';
import type { Logger } from '../log.ts';
import { sameRef } from '../model-control/labels.ts';
import type { ModelChoice } from '../model-control/module.ts';
import type { ModelRef } from '../models/types.ts';
import { ownVoiceIn, ownVoiceSince } from '../runtime/input.ts';
import type { FirstMessage, HandlerAnswer, HandlerContext } from '../runtime/turn-handlers.ts';
import type { EventRow, Store, Tx } from '../store/index.ts';
import { NONE } from '../tools/labels.ts';
import type { ViewCards } from '../views/module.ts';
import { type AskParts, type Purse, type Said, askOnce } from './ask.ts';
import { cardOf } from './card.ts';
import { ANSWER, COMPARE, FORM, askedAlone, askedToCompare, comparedIn } from './prompt.ts';
import { type Subject, lastAnswered, subjectOf } from './subject.ts';
import { lastWish, mayMeanNo, saysNo, wantsSecond } from './words.ts';

/** The notice while it is being asked, with "Undo", and the line on how it went. */
export const ASKING = 'second_opinion';
export const OVER = 'second_opinion_over';
/** The question of a card on which a tap asks, when the wish stood beside other words. Until then it costs nothing. */
export const OFFER = 'second_opinion_offer';
export const YES = 'Ask another model';
const NO = 'No, thanks';

/** A tap on "Undo" until then costs nothing (R-591, point 6). */
export const HOLD_MS = 3_000;
const ANSWER_MS = 90_000;
const COMPARE_MS = 45_000;
/** With room for what a model thinks before it writes. */
const TOKENS = { answer: 3_000, compare: 1_500 } as const;
/** Of what the work has left, as for a run that another one begins (L14). */
const SHARE = 1 / 4;

export interface OpinionParts extends AskParts {
  store: () => Store;
  log: () => Logger;
  choice: () => ModelChoice;
  linked: () => Pick<LinkedRunsPort, 'left'>;
  cards: () => ViewCards;
  /** Begins the work of this module, whose turn after a start comes only within a minute. Not in a transaction. */
  begun: () => Promise<'ready' | 'off'>;
}

type End = 'back' | 'stopped' | 'paused' | 'down';
interface Job {
  cardId: string;
  deviceId: string;
  threadId: string;
  /** Whose answer it is about. */
  about: string;
  /** On whose account it goes: the run in which the owner asked for it. */
  runId: string;
  subject: Pick<Subject, 'question' | 'answer'>;
  /** The event of the request. What the owner says in this talk after it may take it back. */
  since: number;
  chain: ModelRef[];
  name: string;
  purse: Purse;
  stop: AbortController;
  isSent: boolean;
  /** Fires when it is over, however it went. */
  done: Promise<void>;
}

type Other = Extract<ReturnType<ModelChoice['otherMaker']>, { ok: true }>;
interface Found {
  subject: Subject;
  other: Other;
}
/** Whose wish it is, and in which talk. `since`: the event with which they said so. */
interface Wanted {
  threadId: string;
  runId: string;
  about: string | null;
  deviceId: string | null;
  since: number;
  /** The card on which they tapped, which its answer ends. */
  offer?: string;
}

/** Asks another company for its answer to a question that has one, when the owner wants it, and shows both (L96). */
export class SecondOpinions {
  readonly #p: OpinionParts;
  /** By the card that says it. Those of a transaction that was undone are never begun. */
  readonly #waiting = new Map<string, Job>();
  readonly #live = new Map<string, Job>();
  #hasBegun = false;

  constructor(p: OpinionParts) {
    this.#p = p;
  }

  // -- What starts it, and what takes it back

  /** The turn handler: a message that is only this wish, or that may be a no to one that waits. */
  readonly answer = (m: FirstMessage, ctx: HandlerContext): HandlerAnswer => {
    if (!ctx.read((r) => isInTheirHand(r, m.id))) return 'pass';
    const { threadId, runId } = m;
    if (mayMeanNo(m.words)) return this.#deny(m, ctx);
    const wish = wantsSecond(m.words);
    // It has to hear when the question has its answer.
    if (wish === 'named' || wish === 'beside') this.#wake();
    if (wish !== 'alone') return 'pass';
    return {
      handled: (t) => {
        const [deviceId, since] = [deviceOf(t, m.id), seqOf(t, threadId, m.id)];
        this.ask(t, { threadId, runId, deviceId, about: lastAnswered(t, threadId), since });
        return undefined;
      },
    };
  };

  /** A plain no is answered here. What only may be one ends what was not sent, and the bot reads it as well. */
  #deny({ id, words, threadId, runId }: FirstMessage, ctx: HandlerContext): HandlerAnswer {
    const cardId = ctx.read((r) => askingIn(r, threadId));
    const isPlain = saysNo(words);
    if (cardId !== null && isPlain)
      return {
        handled: (t) => {
          this.takeBack(t, cardId, deviceOf(t, id));
          say(t, { threadId, runId }, 'The second opinion was stopped. The first answer stands.');
          return undefined;
        },
      };
    const isUnsent = cardId !== null && this.#live.get(cardId)?.isSent !== true;
    if (!isUnsent && ctx.read((r) => offersIn(r, threadId)).length === 0) return 'pass';
    return {
      also: (t) => {
        if (isUnsent) this.takeBack(t, cardId, deviceOf(t, id));
        endOffers(t, threadId);
        return undefined;
      },
    };
  }

  /** Always shows one card and gives its id: who is asked, with the way back, or why nobody is. */
  ask(t: Tx, w: Wanted): string {
    const { threadId, runId, about, deviceId, since } = w;
    endOffers(t, threadId, w.offer);
    if (askingIn(t, threadId) !== null) return say(t, w, 'A second opinion is being asked for already.');
    if (isDenied(t, threadId, since)) return say(t, w, 'Taken back. Nobody else was asked.');
    const found = this.#whom(t, w);
    if (typeof found === 'string') return say(t, w, found);
    const { subject, other } = found;
    const cardId = shown(
      putNotice(t, {
        ...{ code: ASKING, actions: ['undo'], threadId, runId },
        text: `Asking ${other.name} for a second opinion. The first answer stands.`,
      }),
    );
    this.#waiting.set(cardId, {
      ...{ cardId, threadId, runId, since, chain: other.chain, name: other.name },
      ...{ deviceId: String(deviceId), about: String(about) },
      subject: { question: subject.question, answer: subject.answer },
      ...{ purse: { left: other.leftMicro }, stop: new AbortController(), isSent: false },
      done: Promise.resolve(),
    });
    this.#wake();
    return cardId;
  }

  /** Who can be asked about what, or a sentence that says why nobody can. */
  #whom(t: Tx, { threadId, runId, about, deviceId }: Wanted): Found | string {
    if (deviceId === null || !mayAsk(t, deviceId, threadId)) return NOT_OWN;
    if (isPaused(t)) return 'Xinu Bot is paused, so nobody was asked for a second opinion.';
    if (about === null) return 'There is no answer here yet that another model could look at.';
    const subject = subjectOf(t, about);
    if (typeof subject === 'string') return subject;
    if (subject.threadId !== threadId) return NOT_OWN;
    const wanted = Math.floor(this.#p.linked().left(t, runId) * SHARE);
    if (wanted <= 0) return NO_MONEY;
    const { bot, space, first } = subject;
    const where = { bot, space, threadId, runId: about };
    const other = this.#p.choice().otherMaker(t, where, { first: first.ref, wanted });
    return other.ok ? { subject, other } : other.why;
  }

  /** A card that asks whether to ask. Where nobody could be asked there is none. */
  #offer(t: Tx, w: Wanted): void {
    const { threadId, runId, about } = w;
    if (about === null || askingIn(t, threadId) !== null || isDenied(t, threadId, w.since)) return;
    if (typeof this.#whom(t, w) === 'string') return;
    endOffers(t, threadId);
    putQuestion(t, {
      ...{ kind: OFFER, asks: about, threadId, runId, labels: NONE, options: [YES, NO] },
      prompt: 'Shall another model look at this too? Nobody has been asked yet.',
      kept: { threadId, runId, about },
    });
  }
  /** It stands for as long as that answer is one that another model can look at. A tap always tells what became of it. */
  readonly offer: QuestionKind = {
    tells: true,
    inTalk: true,
    act: (t, card, w, c) => {
      this.offered(t, card.id, w, c.deviceId);
    },
    over: (r, { kept }) => {
      const subject = subjectOf(r, kept['about'] as string);
      return typeof subject === 'string' ? subject : null;
    },
  };
  /** The answer on that card. */
  offered(
    t: Tx,
    offer: string,
    { answer, kept }: { answer: string; kept: JsonObject },
    deviceId: string,
  ): void {
    if (answer !== YES) return;
    const { threadId, runId, about } = kept as { threadId: string; runId: string; about: string };
    this.ask(t, { threadId, runId, about, deviceId, offer, since: headOf(t) });
  }

  #wake(): void {
    // Whoever is in a transaction ends it first.
    void Promise.resolve()
      .then(() => this.#p.begun())
      .then((state) => {
        if (state === 'ready') return;
        for (const job of this.#waiting.values())
          this.#close(job, `${job.name} could not be asked, so there is no second opinion.`);
        this.#waiting.clear();
      })
      .catch((e: unknown) => this.#p.log().error('second_opinion.start', e));
  }

  /** "Undo", or a word that says the same. In the transaction of the tap; the request ends with its commit. */
  takeBack(t: Tx, cardId: string, deviceId: string | null): void {
    const job = this.#live.get(cardId);
    const text =
      job?.isSent === true
        ? `Stopped. ${job.name} had been asked already, so it may still cost a little.`
        : 'Taken back. Nobody else was asked.';
    t.updateCard(cardId, {
      ...{ state: 'resolved', resolvedBy: deviceId },
      body: { code: OVER, text, actions: [] },
    });
  }

  // -- What it hears

  saw(events: readonly EventRow[]): void {
    for (const { type, payload } of events) {
      if (type === 'system.paused') this.#endAll('paused');
      else if (type === 'card.created') this.#begin(cardIn(payload).id);
      else if (type === 'card.updated') {
        const { id, state } = cardIn(payload);
        if (state !== 'open') this.#end(id, 'back');
      } else if (type === 'message.created')
        this.#heard((payload as unknown as { message: MessageRecord }).message);
      else if (type === 'run.state') {
        const { runId, state } = payload as { runId: string; state: string };
        if (state === 'succeeded') this.#answered(runId);
      }
    }
  }

  /**
   * What the owner says to a run at work reaches no handler, so it is read here. A message that begins a run is left to the
   * handler, and before anything is sent all of them are read once more.
   */
  #heard({ id, threadId, role, runId }: MessageRecord): void {
    if (role !== 'owner') return;
    const jobs = [...this.#live.values()].filter((job) => job.threadId === threadId);
    if (jobs.length === 0) return;
    // Whoever is told of a commit does not write in it.
    void Promise.resolve()
      .then(() =>
        this.#p.store().tx((t) => {
          if (runId === undefined && t.prepare(AT_WORK).get([threadId]) === undefined) return;
          const said = ownVoiceSince(t, threadId, seqOf(t, threadId, id) - 1).slice(0, 1);
          for (const job of jobs)
            if (said.some((x) => saysNo(x) || (!job.isSent && mayMeanNo(x))) && this.#stillOpen(t, job))
              this.takeBack(t, job.cardId, deviceOf(t, id));
        }),
      )
      .catch((e: unknown) => this.#p.log().error('second_opinion.heard', e));
  }

  /** The question of this run had the wish in it, and has its answer now. */
  #answered(runId: string): void {
    const { store, log } = this.#p;
    // Whoever is told of a commit does not write in it.
    void Promise.resolve()
      .then(() => {
        const found = store().readTx((r) => {
          const run = findRun(r, runId);
          if (run === null || !isOwnersTurn(run) || isHandled(r, runId)) return null;
          const said = ownVoiceIn(r, runId);
          const last = lastWish(said.map(({ text }) => text));
          const by = said[last?.at ?? -1];
          if (last === null || by === undefined) return null;
          // A restart can share the millisecond of the last answer. Never repeat a paid request.
          if (r.prepare(ALREADY_ASKED).get([runId]) !== undefined) return null;
          const { threadId } = run;
          const since = seqOf(r, threadId, by.id);
          return { wish: last.wish, threadId, runId, about: runId, deviceId: by.deviceId, since };
        });
        if (found !== null)
          store().tx((t) => {
            if (found.wish === 'beside') this.#offer(t, found);
            // The owner knows what they have said since: no card for it.
            else if (!isDenied(t, found.threadId, found.since)) this.ask(t, found);
          });
      })
      .catch((e: unknown) => log().error('second_opinion.ask', e, { run: runId }));
  }

  // -- One of them

  #begin(cardId: string): void {
    const job = this.#waiting.get(cardId);
    if (job === undefined) return;
    this.#waiting.delete(cardId);
    this.#live.set(cardId, job);
    job.done = this.#run(job).finally(() => this.#live.delete(cardId));
  }

  #end(cardId: string, why: End): void {
    this.#live.get(cardId)?.stop.abort(why);
  }
  #endAll(why: End): void {
    for (const cardId of this.#live.keys()) this.#end(cardId, why);
  }

  async #run(job: Job): Promise<void> {
    const { log } = this.#p;
    try {
      const line = await this.#both(job);
      if (line !== null) this.#close(job, line);
    } catch (e) {
      const why = job.stop.signal.aborted ? (job.stop.signal.reason as End) : null;
      try {
        if (why === null) {
          log().error('second_opinion.failed', e, { run: job.runId });
          this.#close(job, `${job.name} could not be asked, so there is no second opinion.`);
        } else if (why === 'stopped')
          this.#p.store().tx((t) => this.#stillOpen(t, job) && this.takeBack(t, job.cardId, null));
        else if (why === 'paused')
          this.#close(
            job,
            'Xinu Bot was paused, so the second opinion was stopped. Ask for it again when it goes on.',
          );
      } catch (inner) {
        log().error('second_opinion.close', inner, { run: job.runId });
      }
    }
  }

  /** The two requests and the card. A sentence: why there is no card. */
  async #both(job: Job): Promise<string | null> {
    const { signal } = job.stop;
    await this.#hold(signal);
    if (!this.#p.store().readTx((r) => this.#stillOpen(r, job))) return null;
    // One that no handler and nobody else has read yet: in doubt nothing is sent.
    if (this.#p.store().readTx((r) => isDenied(r, job.threadId, job.since))) throw this.#stop(job);
    const now = this.#subject(job);
    if (typeof now === 'string') return now;
    const first = this.#permitted(job, now, job.chain);
    if (typeof first === 'string') return first;
    const send = (
      q: Pick<Parameters<typeof askOnce>[1], 'chain' | 'labels' | 'system' | 'body' | 'output'>,
      n: 1 | 2,
    ): Promise<Said> => {
      job.isSent = true;
      return askOnce(
        this.#p,
        {
          ...{ ...q, threadId: job.threadId, space: now.space, runId: job.runId, purse: job.purse },
          stepId: `second:${job.cardId}:${n}`,
          ...(n === 1
            ? { maxOutputTokens: TOKENS.answer, ms: ANSWER_MS }
            : { maxOutputTokens: TOKENS.compare, ms: COMPARE_MS }),
        },
        signal,
      );
    };
    const second = await send({ chain: first, labels: now.labels, system: ANSWER, body: askedAlone(now) }, 1);
    if (!second.ok) return WHY[second.why](job.name);
    // The talk goes on meanwhile, and may hold by now what the other company may not have.
    const later = this.#subject(job);
    if (typeof later === 'string') return later;
    const name = this.#p.choice().nameOf(second.ref);
    const again = this.#permitted(job, later, [second.ref]);
    if (typeof again === 'string')
      return this.#show(job, { second: { name, answer: second.text }, compared: null });
    const compared = await send(
      {
        ...{ chain: again, labels: later.labels, system: COMPARE, output: FORM },
        body: askedToCompare(later.question, later.answer, second.text),
      },
      2,
    );
    if (!compared.ok)
      this.#p.log().info('second_opinion.not_compared', { run: job.runId, why: compared.why });
    return this.#show(job, {
      second: { name, answer: second.text },
      compared: compared.ok ? comparedIn(compared.text) : null,
    });
  }

  #stop(job: Job): Error {
    job.stop.abort('stopped' satisfies End);
    return new Error('the owner said no');
  }

  /** Recheck the owner's current bounds without adding a model to the original choice. */
  #permitted(job: Job, s: Subject, chain: ModelRef[]): ModelRef[] | string {
    const where = { bot: s.bot, space: s.space, threadId: s.threadId, runId: job.about };
    const other = this.#p
      .store()
      .readTx((r) => this.#p.choice().otherMaker(r, where, { first: s.first.ref, wanted: job.purse.left }));
    if (!other.ok) return other.why;
    job.purse.left = Math.min(job.purse.left, other.leftMicro);
    const left = chain.filter((ref) => other.chain.some((allowed) => sameRef(ref, allowed)));
    return left.length > 0 ? left : 'The choice of models has changed, so nobody else was asked.';
  }

  #show(job: Job, o: Pick<Parameters<typeof cardOf>[0], 'second' | 'compared'>): string | null {
    const { store, cards, redactor } = this.#p;
    return store().tx((t) => {
      if (!this.#stillOpen(t, job)) return null;
      const s = this.#subjectIn(t, job);
      if (typeof s === 'string') return s;
      const made = cardOf({
        ...o,
        first: { name: s.first.name, answer: s.answer },
        ...{ files: s.files, untrusted: s.labels.untrusted },
      });
      const { value } = redactor().redactJson(made as unknown as Json, 'store', { thread: job.threadId });
      const { bot, space, threadId, labels } = s;
      cards().put(t, {
        ...(value as unknown as typeof made),
        bot,
        space,
        threadId,
        labels,
        runId: job.runId,
      });
      t.updateCard(job.cardId, {
        ...{ state: 'resolved', resolvedBy: null },
        body: { code: OVER, text: `${o.second.name} has given a second opinion.`, actions: [] },
      });
      return null;
    });
  }

  /** As it is now; what was forgotten or changed since the owner asked is given to nobody. */
  #subject = (job: Job): Subject | string => this.#p.store().readTx((r) => this.#subjectIn(r, job));
  #subjectIn(r: Reader, job: Job): Subject | string {
    if (!mayAsk(r, job.deviceId, job.threadId)) return NOT_OWN;
    const s = subjectOf(r, job.about);
    if (typeof s === 'string') return s;
    const isSame = s.question === job.subject.question && s.answer === job.subject.answer;
    return isSame ? s : 'The question or its answer has changed since, so there is no second opinion.';
  }

  /** The line stays open until the owner has seen why nothing came. */
  #close(job: Job, text: string): void {
    this.#p.store().tx((t) => {
      if (this.#stillOpen(t, job)) t.updateCard(job.cardId, { body: { code: OVER, text, actions: ['ack'] } });
    });
  }
  #stillOpen = (r: Reader, { cardId }: Job): boolean =>
    r.prepare("SELECT 1 AS n FROM cards WHERE id = ? AND state = 'open'").get([cardId]) !== undefined;

  #hold(signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = this.#p.clock.setTimer(HOLD_MS, resolve);
      const off = (): void => {
        timer.cancel();
        reject(new Error('it was taken back'));
      };
      if (signal.aborted) off();
      else signal.addEventListener('abort', off, { once: true });
    });
  }

  // -- Start and stop

  /**
   * What the last daemon was asking is not asked again by itself, as it might be paid twice. `since`: the start of this
   * daemon. A question that was answered between that and now is looked at once.
   */
  start(since: number): void {
    if (!this.#hasBegun)
      for (const { id } of this.#p.store().readTx((r) => r.prepare(ENDED).all([since])))
        this.#answered(String(id));
    this.#hasBegun = true;
    for (const cardId of this.#waiting.keys()) this.#begin(cardId);
    this.#p.store().tx((t) => {
      for (const row of t.prepare(OPEN).all([null])) {
        const id = String(row['id']);
        if (!this.#live.has(id)) t.updateCard(id, { body: { code: OVER, text: CUT_OFF, actions: ['ack'] } });
      }
    });
  }

  async stop(): Promise<void> {
    const all = [...this.#live.values()];
    this.#endAll('down');
    await Promise.allSettled(all.map((job) => job.done));
  }
}

const NOT_OWN = 'This device cannot ask for a second opinion here.';
const mayAsk = (r: Reader, deviceId: string, threadId: string): boolean =>
  r.prepare(`SELECT 1 FROM devices WHERE id = ? AND ${IN_HAND}`).get([deviceId]) !== undefined &&
  new Visibility(r, deviceId).thread(threadId);
const ALREADY_ASKED = `SELECT 1 FROM cards c WHERE c.run_id = ? AND c.created_by = 'engine'
  AND (c.kind = 'notice' AND c.body ->> '$.code' IN ('${ASKING}', '${OVER}')
    OR c.kind = 'question' AND c.body ->> '$.options[0]' = '${YES}') LIMIT 1`;
const AT_WORK = "SELECT 1 AS n FROM runs WHERE thread_id = ? AND state IN ('running', 'needs_owner') LIMIT 1";
const NO_MONEY = 'This work may not spend enough for a second opinion, so nobody else was asked.';
const CUT_OFF = 'This second opinion was cut off by a restart. Ask for it again if you still want it.';
const WHY: Readonly<Record<Extract<Said, { ok: false }>['why'], (name: string) => string>> = {
  refused: (name) => `${name} turned this down, so there is no second opinion.`,
  late: (name) => `${name} did not answer in time, so there is no second opinion.`,
  failed: (name) => `${name} did not answer, so there is no second opinion.`,
  money: () => NO_MONEY,
  policy: () => 'What this talk holds may not go to another company, so nobody else was asked.',
};

const ENDED = "SELECT id FROM runs WHERE ended_at >= ? AND state = 'succeeded' ORDER BY rowid";
const cardIn = (payload: Json): CardRecord => (payload as unknown as { card: CardRecord }).card;
const OPEN = `SELECT id FROM cards WHERE kind = 'notice' AND state = 'open' AND json_extract(body, '$.code') = '${ASKING}'
  AND (?1 IS NULL OR thread_id = ?1)`;
const askingIn = (r: Reader, threadId: string): string | null => {
  const row = r.prepare(OPEN).get([threadId]);
  return row === undefined ? null : String(row['id']);
};
/** The open cards that offer one in this talk. */
const offersIn = (r: Reader, threadId: string): string[] =>
  r
    .prepare(
      `SELECT c.id FROM cards c JOIN cursors k ON k.stream = 'card:' || c.id AND k.account_id = 'question:${OFFER}'
       WHERE c.thread_id = ? AND c.state = 'open'`,
    )
    .all([threadId])
    .map((c) => String(c['id']));
const endOffers = (t: Tx, threadId: string, except?: string): void => {
  for (const id of offersIn(t, threadId)) if (id !== except) t.updateCard(id, { state: 'superseded' });
};
/** Whether the owner has said since then what may be a no. */
const isDenied = (r: Reader, threadId: string, since: number): boolean =>
  ownVoiceSince(r, threadId, since).some(mayMeanNo);
export const headOf = (r: Reader): number => Number(r.prepare(`SELECT ${HEAD} AS n`).get([])?.['n'] ?? 0);
/** The event with which a message came. */
const seqOf = (r: Reader, threadId: string, messageId: string): number =>
  Number(
    r
      .prepare(
        `SELECT seq FROM events WHERE thread_id = ? AND type = 'message.created'
           AND json_extract(payload, '$.message.id') = ?`,
      )
      .get([threadId, messageId])?.['seq'] ?? 0,
  );
const isHandled = (r: Reader, runId: string): boolean =>
  r.prepare('SELECT handled_by FROM runs WHERE id = ?').get([runId])?.['handled_by'] != null;
const deviceOf = (r: Reader, messageId: string): string | null => {
  const id = r.prepare('SELECT device_id FROM messages WHERE id = ?').get([messageId])?.['device_id'];
  return typeof id === 'string' ? id : null;
};
/** One line of ours in the talk. */
const say = (t: Tx, { threadId, runId }: Pick<Wanted, 'threadId' | 'runId'>, text: string): string =>
  shown(putNotice(t, { code: OVER, text, threadId, runId }));
/** Only a notice without a talk can have no card. */
function shown(cardId: string | null): string {
  if (cardId === null) throw new XinuError('not_found', 'no such thread');
  return cardId;
}
