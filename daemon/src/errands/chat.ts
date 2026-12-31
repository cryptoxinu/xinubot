import type { JsonObject } from '@xinu/proto';
import { labelsOfRun } from '../bots/delegation/answer.ts';
import type { PageNow } from '../browser/types.ts';
import { pause } from '../clock.ts';
import { type Reader, readRun } from '../engine/rows.ts';
import { XinuError, withMore } from '../errors.ts';
import { IN_HAND } from '../gateway/owner-act.ts';
import { textOf } from '../memory/pass/turns.ts';
import { asksWhoWrites } from '../runtime/who-writes.ts';
import { unionLabels } from '../store/tx.ts';
import { requireGoing } from '../tools/limits.ts';
import type { ToolContext } from '../tools/types.ts';
import { ownMessages } from '../web/address-record.ts';
import { askWhether, askWho, chatOf, withChat } from './chat-cards.ts';
import { end, expire, isLapsed, requireSigned } from './flow.ts';
import { isProvedUndone } from './fill.ts';
import { isRefused } from './outcome.ts';
import type { ErrandParts } from './parts.ts';
import { requireLetOut } from './press.ts';
import { digestOfValue } from './sources.ts';
import { change, readErrand } from './store.ts';
import type { ErrandTabs, Look } from './tab.ts';
import { click } from './tab.ts';
import { linesNow } from './typed.ts';
import {
  CHAT_PAGE,
  MOST_LINE,
  TALK_READ,
  type Talk,
  isPassing,
  newLines,
  oneLine,
  seenIn,
  talkOf,
  unknownIn,
} from './talk.ts';
import type { Errand } from './types.ts';

const LISTEN_MS = 90_000;
const LOOK_MS = 2000;
/** A desk that has the words shows them within so long. */
const ECHO_MS = 10_000;
const EMPTY_MS = 4000;
const ECHO_LOOK_MS = 500;
/** A window that is drawn anew is away for a moment. */
const MOST_MISSES = 3;
const MOST_LOG = 80;
const MOST_OWN = 30;

export type Heard =
  /** What has come since the bot last heard of it. Nothing: nobody has written for a while. */
  | { is: 'lines'; e: Errand; lines: string[]; ready: boolean; word?: string }
  /** The owner has a question about this chat before them. */
  | { is: 'asks'; e: Errand }
  | { is: 'theirs'; e: Errand; why: string }
  | { is: 'gone' | 'over'; e: Errand };
export type Told =
  /** `isShown`: the window shows it as written. */
  | { is: 'sent'; e: Errand; isShown: boolean; lines: string[] }
  /** Not a word of it has gone out. */
  | { is: 'held'; e: Errand; why: string }
  | { is: 'theirs'; e: Errand; why: string };

/** The words that `say` is to send: those of the bot, or those that the owner has given or allowed. */
export function wordsFor(e: Errand, a: { text?: string; typed?: true }): string {
  const { ready } = chatOf(e);
  if (a.typed === true) {
    if (ready === undefined)
      throw new XinuError('conflict', 'no words of the owner wait for this chat', { applied: false });
    return ready.text;
  }
  const text = oneLine(a.text ?? '');
  if (text === '') throw new XinuError('invalid_argument', 'say with `text` what is to be written');
  return text;
}

/** What nobody but the owner does in a chat, in words. A sum that somebody names there is none of it. */
function theirsIn({ facts }: Look): string | null {
  if (facts.payment.fields + facts.payment.frames > 0)
    return 'the chat asks for a payment, and that is the owner’s';
  if (facts.challenge !== undefined && !facts.challenge.solved)
    return 'the chat shows a check that only the owner can pass';
  return null;
}

/** The owner's own words in this conversation, and what they answered to the questions of the bot. */
function ownersWords(r: Reader, threadId: string): string[] {
  const said = ownMessages(r, { threadId }).map(textOf).slice(-MOST_OWN);
  const answers = r
    .prepare(
      `SELECT body ->> 'prompt' AS prompt, body ->> 'answer' AS answer FROM cards
       WHERE thread_id = ? AND kind = 'question' AND state = 'resolved'
         AND resolved_by IN (SELECT id FROM devices WHERE ${IN_HAND}) ORDER BY rowid DESC LIMIT ?`,
    )
    .all([threadId, MOST_OWN])
    .reverse()
    .map((c) => `(asked: ${String(c['prompt'])}) ${String(c['answer'] ?? '')}`);
  return [...said, ...answers].map((l) => l.slice(0, MOST_LINE)).filter((l) => l.trim() !== '');
}

/**
 * The talk with a support desk (R-547): the bot writes as the owner, with what it was given, and hears what comes. What it
 * does not know, what binds the owner and who is writing are questions for them, while the window stays open.
 */
export class Chats {
  readonly #p: ErrandParts;
  readonly #tabs: ErrandTabs;

  constructor(p: ErrandParts, tabs: ErrandTabs) {
    [this.#p, this.#tabs] = [p, tabs];
  }

  /** Until something comes: words of the desk, or the owner's answer. */
  async listen(id: string, ctx: ToolContext): Promise<Heard> {
    const { clock } = this.#p;
    const until = clock.elapsed() + LISTEN_MS;
    for (let misses = 0; ;) {
      requireGoing(ctx);
      const { e, look } = await this.#look(id);
      if (e.state !== 'running') return { is: 'over', e };
      const why = theirsIn(look);
      if (why !== null) return { is: 'theirs', e, why };
      misses = look.talk === undefined ? misses + 1 : 0;
      const { ready, word, asks, unread } = chatOf(e);
      const isOver = clock.elapsed() >= until;
      if (ready !== undefined || word !== undefined) return this.#heard(id);
      if (asks !== undefined) return { is: 'asks', e };
      if (isOver || unread.some((l) => !isPassing(l))) return this.#heard(id);
      if (misses >= MOST_MISSES) return { is: 'gone', e };
      await pause(clock, LOOK_MS, ctx.signal);
    }
  }
  /** The bot knows of it from here on. */
  #heard(id: string): Heard {
    return this.#p.store().tx((t): Heard => {
      const e = readErrand(t, id);
      const { unread, word, ready } = chatOf(e);
      const now = withChat(this.#p, t, e, { unread: [], word: undefined });
      return {
        ...{ is: 'lines', e: now, lines: unread, ready: ready !== undefined },
        ...(word === undefined ? {} : { word }),
      };
    });
  }

  /** Writes one message. Whatever is not sure to be the owner's is before them first, and then nothing is written. */
  async say(id: string, a: { text?: string; typed?: true }, ctx: ToolContext): Promise<Told> {
    const p = this.#p;
    requireGoing(ctx);
    const e = this.#read(id);
    const text = wordsFor(e, a);
    const no = (why: string): never => {
      throw new XinuError('approval_mismatch', why, { applied: false });
    };
    if (digestOfValue('text', text) !== messageIn(ctx)) no('these are not the words that were judged');
    if (p.store().tx((t) => t.clean(text, e.threadId)) !== text)
      no('a password or a key has no place in a chat');
    const now = await untouched(async () => {
      const first = await this.#open(id, a);
      if ('is' in first) return first;
      if (a.typed === true) return first;
      const why = await this.#asks(first.e, text, ctx);
      // The desk may have written while it was read, and the page is another one by now.
      return why === null ? this.#open(id, a) : { is: 'held' as const, e: this.#read(id), why };
    });
    return 'is' in now ? now : this.#send(now.e, { ...now, text, isTyped: a.typed === true }, ctx);
  }
  #read(id: string): Errand {
    return this.#p.store().readTx((r) => readErrand(r, id));
  }

  /** The window as it stands, when a message may go into it. */
  async #open(
    id: string,
    { typed }: { typed?: true },
  ): Promise<{ e: Errand; look: Look; talk: Talk } | Told> {
    const { e, look } = await this.#look(id);
    const held = (why: string): Told => ({ is: 'held', e, why });
    const why = theirsIn(look);
    if (why !== null) return { is: 'theirs', e, why };
    const { asks, ready } = chatOf(e);
    if (asks !== undefined)
      return held('the owner has a question about this chat: call `listen`, which waits for their answer');
    if (typed !== true && ready?.by === 'owner')
      return held('the owner has given their own words: send them first, with `say` and `typed`');
    const { talk } = look;
    if (talk === undefined) return held('the window of the chat is not there now: call `listen`');
    const others = talk.receives.filter((o) => e.record?.receives.includes(o) !== true);
    if (others.length === 0) return { e, look, talk };
    this.#reaches(id, others);
    return held('the chat reaches somebody who is not on the sheet yet: `ask` puts them on it');
  }
  /** They stand on the next sheet. */
  #reaches(id: string, origins: readonly string[]): void {
    this.#p.store().tx((t) => {
      const e = readErrand(t, id);
      const pages = e.plan.pages.map((k) =>
        k.page === CHAT_PAGE ? { ...k, receives: [...new Set([...k.receives, ...origins])].sort() } : k,
      );
      change(t, id, this.#p.clock.now(), { plan: { ...e.plan, pages } });
    });
  }

  /** Looks at the page and takes in what has come. */
  async #look(id: string): Promise<{ e: Errand; look: Look }> {
    const p = this.#p;
    const e = this.#read(id);
    if (e.state === 'running' && isLapsed(p, e)) {
      p.store().tx((t) => expire(p, t, readErrand(t, id)));
      throw new XinuError('conflict', 'the time for this chat is over: open it anew', { applied: false });
    }
    let look: Look;
    try {
      look = await this.#tabs.look(e, CHAT_PAGE);
    } catch (error) {
      if (!(error instanceof XinuError) || error.code !== 'not_found') throw error;
      p.store().tx((t) => {
        const now = readErrand(t, id);
        if (now.state === 'running') end(p, t, now, { state: 'interrupted', step: 'interrupted' });
      });
      const why = 'the window of this chat was closed, and nobody can go on in it: open a new one';
      throw new XinuError('not_found', why, { applied: false });
    }
    const { talk } = look;
    return { e: talk === undefined ? this.#read(id) : this.#took(id, talk), look };
  }
  #took(id: string, { lines }: Talk): Errand {
    const p = this.#p;
    return p.store().tx((t) => {
      const e = readErrand(t, id);
      const chat = chatOf(e);
      const { said, left } = newLines(lines, chat.seen, chat.mine);
      if (said.length === 0 && left.length === chat.mine.length) return e;
      const now = p.clock.now();
      const texts = said.map((l) => t.clean(l.slice(0, MOST_LINE), e.threadId));
      const next = withChat(p, t, e, {
        ...{ seen: seenIn(lines, chat.seen), mine: left },
        unread: [...chat.unread, ...texts].slice(-MOST_LOG),
        log: [...chat.log, ...texts.map((text) => ({ by: 'desk' as const, text, at: now }))].slice(-MOST_LOG),
      });
      const question = e.state === 'running' ? asksWhoWrites(texts.join('\n')) : null;
      return question === null ? next : askWho(p, t, next, question);
    });
  }

  /**
   * Whether the owner has to see this message first. Null: it says what they want with what they gave, and goes as it is.
   */
  async #asks(e: Errand, text: string, ctx: ToolContext): Promise<string | null> {
    const p = this.#p;
    const { log } = chatOf(e);
    const { facts, owner, labels } = p.store().readTx((r) => ({
      facts: linesNow(p, r, e).flatMap((l) => (l.source.kind === 'file' ? [] : [`${l.label}: ${l.value}`])),
      owner: ownersWords(r, e.threadId),
      labels: unionLabels(e.labels, labelsOfRun(r, readRun(r, e.runId))),
    }));
    const known = [e.purpose, ...facts, ...owner, ...log.map((l) => l.text)];
    const put = (why: string): string => {
      p.store().tx((t) => askWhether(p, t, readErrand(t, e.id), { text, why }));
      return 'the owner sees this message first: call `listen`, which waits for their answer';
    };
    const unknown = unknownIn(text, known, new Date(p.clock.now()).getUTCFullYear());
    if (unknown !== null) return put(`Nobody has given the bot “${unknown}”.`);
    const says = await p.chats(
      {
        ...{ of: { runId: e.runId, bot: e.bot, space: e.space, threadId: e.threadId }, stepId: ctx.stepId },
        ...{ labels, purpose: e.purpose, facts, owner, talk: log.slice(-TALK_READ), message: text },
      },
      ctx.signal,
    );
    const last = log.findLast((l) => !isPassing(l.text));
    if (says?.asked === true && last?.by === 'desk') {
      p.store().tx((t) => askWho(p, t, readErrand(t, e.id), last.text));
      return 'they ask who is writing, and only the owner answers that: call `listen`, which waits for it';
    }
    switch (says?.message) {
      case 'fine':
        return null;
      case 'says_who':
        return 'it says who or what is writing, and only the owner does that: word it without that';
      case 'new_fact':
        return put('It says something that you have not told the bot.');
      case 'binds':
        return put('It agrees to something that you have not asked for.');
      case undefined:
        return put('No model could check it.');
    }
  }

  /** Types it, looks whether it stands there, and sends it once. */
  async #send(
    e: Errand,
    o: { look: Look; talk: Talk; text: string; isTyped: boolean },
    ctx: ToolContext,
  ): Promise<Told> {
    const p = this.#p;
    const { id } = e;
    const lease = this.#tabs.lease(e);
    const receives = e.record?.receives ?? [];
    const no = (why: string): never => {
      throw new XinuError('tool_failed', why, { applied: false });
    };
    const text = o.talk.box.tag === 'input' ? oneLine(o.text) : o.text;
    const { maxLength = Infinity } = o.talk.box;
    if (text.length > maxLength) return no(`the chat takes ${maxLength} characters at once: write less`);
    const requireSame = async (now: PageNow, holds?: string): Promise<void> => {
      const is = talkOf(await now.form());
      const same = is !== null && is.box.key === o.talk.box.key;
      if (!same || is.receives.some((x) => !receives.includes(x)))
        throw new XinuError('approval_mismatch', 'the window of the chat is another one now');
      if (holds !== undefined && oneLine(is.box.value) !== oneLine(holds))
        throw new XinuError('approval_mismatch', 'something else stands in the field of the chat');
      p.store().readTx((r) => requireSigned(p, r, id, ctx.approved?.target ?? {}));
      requireGoing(ctx);
    };
    const { box } = o.talk;
    try {
      const typing = { kind: 'type', ref: box.ref, text, replace: true } as const;
      await p.browser().press(lease, o.look.map.snapshotId, typing, {
        ...{ check: requireSame, to: receives, signal: ctx.signal },
      });
    } catch (error) {
      // Words that only stand in the field have been said to nobody.
      if (isProvedUndone(error) || !(error instanceof XinuError)) throw error;
      throw new XinuError(error.code, error.message, { ...error.details, applied: false });
    }
    const { talk, map } = await this.#tabs.look(e, CHAT_PAGE);
    if (talk === undefined || oneLine(talk.box.value) !== oneLine(text))
      return no('the field of the chat did not take the words as they are, and nothing was sent');
    const act = talk.send === undefined ? enter(talk.box.ref) : click(talk.send.ref);
    this.#wrote(id, text);
    try {
      await p.browser().press(lease, map.snapshotId, act, {
        ...{ check: (now) => requireSame(now, text), to: receives, sends: true, signal: ctx.signal },
      });
    } catch (error) {
      if (isProvedUndone(error)) {
        this.#unwrote(id, text);
        throw error;
      }
      // It may be out. What the window shows now decides, and nothing is pressed again.
      p.log().info('errands.say', { errand: id, code: error instanceof XinuError ? error.code : 'failed' });
    }
    return this.#sent(e, { text, isTyped: o.isTyped }, ctx);
  }
  #wrote(id: string, text: string): void {
    const p = this.#p;
    p.store().tx((t) => {
      const e = readErrand(t, id);
      const { mine, log } = chatOf(e);
      const lines = text
        .split('\n')
        .map(oneLine)
        .filter((l) => l !== '');
      withChat(p, t, e, {
        mine: [...mine, ...lines].slice(-MOST_LOG),
        log: [...log, { by: 'me' as const, text, at: p.clock.now() }].slice(-MOST_LOG),
      });
    });
  }
  #unwrote(id: string, text: string): void {
    const p = this.#p;
    p.store().tx((t) => {
      const e = readErrand(t, id);
      const { mine, log } = chatOf(e);
      const at = log.findLastIndex((l) => l.by === 'me' && l.text === text);
      const lines = text.split('\n').map(oneLine);
      withChat(p, t, e, {
        mine: mine.filter((m) => !lines.includes(m)),
        log: log.filter((_, i) => i !== at),
      });
    });
  }

  /** What became of the press, by what the window shows (never by the press alone). */
  async #sent(e: Errand, o: { text: string; isTyped: boolean }, ctx: ToolContext): Promise<Told> {
    const p = this.#p;
    const { id } = e;
    const lines = o.text
      .split('\n')
      .map(oneLine)
      .filter((l) => l !== '');
    const start = p.clock.elapsed();
    let isEmpty = false;
    let isIdle = false;
    for (;;) {
      const look = await this.#look(id).then(
        (x) => x,
        () => null,
      );
      const waited = p.clock.elapsed() - start;
      if (look !== null) {
        const { facts, talk } = look.look;
        if (facts.pressed === 'held') this.#unwrote(id, o.text);
        requireLetOut(p, look.e, look.look);
        // Many a window shows it at once, whatever the site says to it.
        if (isRefused(facts)) {
          this.#unwrote(id, o.text);
          const why = `the site refused the message (${facts.lastRequest?.status ?? 0})`;
          throw new XinuError('tool_failed', why, { applied: false });
        }
        const isShown = lines.some((l) => !chatOf(look.e).mine.includes(l));
        if (isShown) return this.#done(id, { isShown, isTyped: o.isTyped, look: look.look });
        isEmpty = talk === undefined ? facts.pressed === 'seen' : oneLine(talk.box.value) === '';
        isIdle = talk !== undefined && !isEmpty && facts.pressed === 'nothing';
        if (isEmpty && waited >= EMPTY_MS)
          return this.#done(id, { isShown, isTyped: o.isTyped, look: look.look });
      }
      if (waited >= ECHO_MS || ctx.signal.aborted) break;
      await pause(p.clock, ECHO_LOOK_MS, ctx.signal);
    }
    const why = isIdle
      ? 'the words still stand in the field of the chat, and nothing was sent'
      : 'the window does not show whether the message was sent';
    if (isIdle) this.#unwrote(id, o.text);
    throw new XinuError(
      'tool_failed',
      why,
      isIdle ? { applied: false } : { applied: 'unknown', because: why },
    );
  }
  #done(id: string, o: { isShown: boolean; isTyped: boolean; look: Look }): Told {
    const p = this.#p;
    // What goes through a line that stays open cannot be held back. Whoever is at its other end stands on the next sheet.
    const { wanted = [] } = o.look.facts;
    if (wanted.length > 0)
      this.#reaches(
        id,
        wanted.map((x) => x.replace(/^ws/, 'http')),
      );
    return p.store().tx((t): Told => {
      const e = readErrand(t, id);
      const { unread } = chatOf(e);
      const now = withChat(p, t, e, { unread: [], ...(o.isTyped ? { ready: undefined } : {}) });
      return { is: 'sent', e: now, isShown: o.isShown, lines: unread };
    });
  }
}

/** Up to here the page was only read. */
async function untouched<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw error instanceof XinuError ? withMore(error, { applied: false }) : error;
  }
}
const enter = (ref: string) => ({ kind: 'key', ref, key: 'Enter' }) as const;
/** The digest of the message that this action was judged for. */
function messageIn(ctx: ToolContext): string | undefined {
  const fields = ctx.approved?.target['fields'] as JsonObject | undefined;
  const of = fields?.['message'];
  return typeof of === 'string' ? of : undefined;
}
