import type { JsonObject } from '@xinu/proto';
import { labelsOfRun } from '../bots/delegation/answer.ts';
import type { PageNow } from '../browser/types.ts';
import { pause } from '../clock.ts';
import { type Reader, readRun } from '../engine/rows.ts';
import { XinuError, withMore } from '../errors.ts';
import { IN_HAND } from '../gateway/owner-act.ts';
import { insideQuotes } from '../policy/outside-name.ts';
import { asksWhoWrites } from '../runtime/who-writes.ts';
import { unionLabels } from '../store/tx.ts';
import { requireGoing } from '../tools/limits.ts';
import type { ToolContext } from '../tools/types.ts';
import { askWhether, askWho, chatOf, takesOther, withChat } from './chat-cards.ts';
import { end, expire, isLapsed, requireSigned } from './flow.ts';
import { isProvedUndone, isSentByItself } from './fill.ts';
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
  begun,
  exchangedIn,
  isBlank,
  isPassing,
  isSameTalk,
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
const MOST_ANSWERS = 30;
/** Of these a sheet keeps no words that could be said. */
const NO_WORDS: ReadonlySet<string> = new Set(['file', 'new_password']);

const HAS_LINE =
  'the chat talks through a line that stays open, and nobody can hold back what goes through it, so it is the owner’s';
/** The site has ended the chat that was signed for, or nobody can say that this is still the same one. */
const OTHER_CHAT = 'this is another chat than the one that was signed for: use `ask`, or `close` it';
const NOTHING_THERE =
  'nothing stands in the chat by which it could be known again, so nobody can say that it stays the same one: it is the owner’s';
const NO_CASE =
  'nothing on the page names the case of this chat, so nobody can say that it stays the same one: it is the owner’s';
const ASTRAY =
  'the page does not send the message to the case that was signed for, or does not say so, and nothing was sent: it is the owner’s';
const UNTOLD =
  'nobody has seen that the message left once and that the site took it, whatever the window shows';
const THEY_WROTE = 'they have written meanwhile, and nothing was sent: call `listen`, and answer that';
const WHO_ASKS =
  'they ask who is writing, and only the owner answers that: call `listen`, which waits for it';

export type Heard =
  /** What has come since the bot last heard of it. Nothing: nobody has written for a while. */
  | { is: 'lines'; e: Errand; lines: string[]; ready: boolean; word?: string }
  /** The owner has a question about this chat before them. */
  | { is: 'asks'; e: Errand }
  | { is: 'theirs'; e: Errand; why: string }
  /** `other`: another chat stands there than the one that was signed for. */
  | { is: 'gone' | 'over' | 'other'; e: Errand };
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
export function theirsIn({ facts, talk }: Pick<Look, 'facts' | 'talk'>): string | null {
  if (facts.payment.fields + facts.payment.frames > 0)
    return 'the chat asks for a payment, and that is the owner’s';
  if (facts.challenge !== undefined && !facts.challenge.solved)
    return 'the chat shows a check that only the owner can pass';
  if (talk !== undefined && (facts.lines ?? []).length > 0) return HAS_LINE;
  if (talk?.cases.length === 0) return NO_CASE;
  return null;
}

/**
 * What the owner has said for this very chat since they signed for it: their words on its own cards, and their answers to
 * what the bot has asked them meanwhile. Whatever else stands in the conversation was not said to be told there, and
 * neither was a question that they were asked: it can name what they said no to. Which cards came after the signature says
 * their number: the clock can be put back, and an answer of before would be told there.
 */
function ownersWords(r: Reader, e: Errand): string[] {
  const { given = [], after = null } = chatOf(e);
  const answers = r
    .prepare(
      `SELECT body ->> 'answer' AS answer FROM cards
       WHERE run_id = ? AND kind = 'question' AND created_by = 'bot' AND state = 'resolved'
         AND rowid > (SELECT rowid FROM cards WHERE id = ?)
         AND resolved_by IN (SELECT id FROM devices WHERE ${IN_HAND}) ORDER BY rowid DESC LIMIT ?`,
    )
    .all([e.runId, after, MOST_ANSWERS])
    .reverse()
    .map((c) => String(c['answer'] ?? ''));
  return [...given, ...answers].map((l) => l.slice(0, MOST_LINE)).filter((l) => l.trim() !== '');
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
      const { e, look } = await this.#look(id, ctx);
      if (e.state !== 'running') return { is: 'over', e };
      const why = theirsIn(look);
      if (why !== null) return { is: 'theirs', e, why };
      misses = look.talk === undefined ? misses + 1 : 0;
      const { ready, word, asks, unread, isOther } = chatOf(e);
      if (isOther === true) return { is: 'other', e };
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
      const first = await this.#open(id, a, ctx);
      if ('is' in first) return first;
      if (a.typed === true) return first;
      const why = await this.#asks(first.e, text, ctx);
      // The desk may have written while it was read, and the page is another one by now.
      return why === null ? this.#open(id, a, ctx) : { is: 'held' as const, e: this.#read(id), why };
    });
    if ('is' in now) return now;
    const isTyped = a.typed === true;
    const isOwn = isTyped && chatOf(now.e).ready?.by === 'owner';
    return this.#send(now.e, { ...now, text, isTyped, isOwn }, ctx);
  }
  #read(id: string): Errand {
    return this.#p.store().readTx((r) => readErrand(r, id));
  }

  /** The window as it stands, when a message may go into it. */
  async #open(
    id: string,
    { typed }: { typed?: true },
    ctx: ToolContext,
  ): Promise<{ e: Errand; look: Look; talk: Talk } | Told> {
    const { e, look } = await this.#look(id, ctx);
    const held = (why: string): Told => ({ is: 'held', e, why });
    const why = theirsIn(look);
    if (why !== null) return { is: 'theirs', e, why };
    const { asks, ready, unread, isOther } = chatOf(e);
    if (isOther === true) return held(OTHER_CHAT);
    if (asks !== undefined)
      return held('the owner has a question about this chat: call `listen`, which waits for their answer');
    if (typed !== true && ready?.by === 'owner')
      return held('the owner has given their own words: send them first, with `say` and `typed`');
    const { talk } = look;
    if (talk === undefined) return held('the window of the chat is not there now: call `listen`');
    if (isBlank(chatOf(e))) return { is: 'theirs', e, why: NOTHING_THERE };
    if (isSameTalk(chatOf(e), talk, look.facts.visit) !== 'same')
      return { is: 'held', e: this.#anew(id, talk, look.facts.visit), why: OTHER_CHAT };
    // The owner's own words are their answer. Those of the bot were worded before it had read this.
    if (ready?.by !== 'owner' && unread.some((l) => !isPassing(l))) return held(THEY_WROTE);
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

  /**
   * Looks at the page and takes in what has come. Where another chat stands than the one that was signed for, it is begun
   * anew, and nothing is written there before the owner has signed for it as well (rule 18).
   */
  async #look(id: string, ctx: ToolContext): Promise<{ e: Errand; look: Look }> {
    for (let misses = 1; ; misses++) {
      const look = await this.#see(id);
      const { talk, facts } = look;
      const e = this.#read(id);
      if (talk === undefined) return { e, look };
      const isLast = misses >= MOST_MISSES;
      // A window that is drawn anew is empty for a moment, and so is one that has only just come up.
      if (isSameTalk(chatOf(e), talk, facts.visit) !== 'other') {
        const now = this.#took(id, talk, facts.visit);
        if (isLast || !isBlank(chatOf(now))) return { e: now, look };
      } else if (isLast) return { e: this.#anew(id, talk, facts.visit), look };
      await pause(this.#p.clock, LOOK_MS, ctx.signal);
      requireGoing(ctx);
    }
  }
  async #see(id: string): Promise<Look> {
    const p = this.#p;
    const e = this.#read(id);
    if (e.state === 'running' && isLapsed(p, e)) {
      p.store().tx((t) => expire(p, t, readErrand(t, id)));
      throw new XinuError('conflict', 'the time for this chat is over: open it anew', { applied: false });
    }
    try {
      return await this.#tabs.look(e, CHAT_PAGE);
    } catch (error) {
      if (!(error instanceof XinuError) || error.code !== 'not_found') throw error;
      p.store().tx((t) => {
        const now = readErrand(t, id);
        if (now.state === 'running') end(p, t, now, { state: 'interrupted', step: 'interrupted' });
      });
      const why = 'the window of this chat was closed, and nobody can go on in it: open a new one';
      throw new XinuError('not_found', why, { applied: false });
    }
  }
  /** What was said in the chat before counts for this one no more: not what was heard, not what the owner had allowed. */
  #anew(id: string, talk: Talk, visit: string | undefined): Errand {
    const p = this.#p;
    return p.store().tx((t) => {
      const e = readErrand(t, id);
      if (e.state !== 'running') return e;
      takesOther(t, e);
      const was = {
        ...{ ...chatOf(e), seen: {}, mine: [], unread: [], given: [], isOther: true as const },
        ...{ asks: undefined, ready: undefined, word: undefined },
      };
      const now = p.clock.now();
      return withChat(
        p,
        t,
        e,
        begun(was, { talk, visit }, now, (s) => t.clean(s, e.threadId)),
      );
    });
  }
  #took(id: string, { lines, places }: Talk, visit: string | undefined): Errand {
    const p = this.#p;
    return p.store().tx((t) => {
      const e = readErrand(t, id);
      const chat = chatOf(e);
      const { said, left } = newLines(lines, chat.seen, chat.mine);
      const window = visit ?? chat.window;
      const isRunning = e.state === 'running';
      // What the desk had asked before anybody came is asked all the same, and it is looked for before a word is said.
      const isFirst = isRunning && chat.isOther !== true && chat.isRead !== true;
      if (!isFirst && said.length === 0 && left.length === chat.mine.length && window === chat.window)
        return e;
      const now = p.clock.now();
      const cleaned = (all: readonly string[]): string[] =>
        all.map((l) => t.clean(l.slice(0, MOST_LINE), e.threadId));
      const texts = cleaned(said);
      const next = withChat(p, t, e, {
        ...{ seen: seenIn(lines, chat.seen), mine: left, window },
        exchanged: exchangedIn(lines, chat.opening ?? []),
        // What came to the window before the first message belongs to it. From there on it is known by what is said.
        ...(isBlank(chat) || places.length === 0 || chat.log.some((l) => l.by === 'me') ? {} : { places }),
        ...(isFirst ? { isRead: true as const } : {}),
        unread: [...chat.unread, ...texts].slice(-MOST_LOG),
        log: [...chat.log, ...texts.map((text) => ({ by: 'desk' as const, text, at: now }))].slice(-MOST_LOG),
      });
      const question = isRunning ? asksWhoWrites((isFirst ? cleaned(lines) : texts).join('\n')) : null;
      return question === null ? next : askWho(p, t, next, question);
    });
  }

  /**
   * Whether the owner has to see this message first. Null: it says what they want with what they gave, and goes as it is.
   */
  async #asks(e: Errand, text: string, ctx: ToolContext): Promise<string | null> {
    const p = this.#p;
    const { log } = chatOf(e);
    const signed = new Set(e.record?.lines.map((l) => l.field));
    const { facts, owner, labels } = p.store().readTx((r) => ({
      facts: linesNow(p, r, e).flatMap((l) =>
        signed.has(l.field) && !NO_WORDS.has(l.source.kind) ? [`${l.label}: ${l.value}`] : [],
      ),
      owner: ownersWords(r, readErrand(r, e.id)),
      labels: unionLabels(e.labels, labelsOfRun(r, readRun(r, e.runId))),
    }));
    const known = [e.purpose, ...facts, ...owner, ...log.map((l) => l.text)];
    const put = (why: string): string => {
      p.store().tx((t) => askWhether(p, t, readErrand(t, e.id), { text, why }));
      return 'the owner sees this message first: call `listen`, which waits for their answer';
    };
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
      return WHO_ASKS;
    }
    // Who writes goes before it: nobody is asked for a yes to a message that is no answer to that.
    const unknown = unknownIn(text, known, new Date(p.clock.now()).getUTCFullYear());
    if (unknown !== null) return put(`Nobody has given the bot “${insideQuotes(unknown)}”.`);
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
    /** `isOwn`: the owner's own words, which are their answer to whatever was asked. */
    o: { look: Look; talk: Talk; text: string; isTyped: boolean; isOwn: boolean },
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
    /** What the desk has written since the message was worded, found at the last moment before the page is touched. */
    let late: (() => Errand) | undefined;
    /** What has come up there since that only the owner does, such as a check for a person. */
    let theirs: string | null = null;
    const requireSame = async (now: PageNow, holds?: string): Promise<void> => {
      const { visit, ...facts } = await now.form();
      const is = talkOf(facts);
      theirs = theirsIn({ facts, ...(is === null ? {} : { talk: is }) });
      if (theirs !== null) throw new XinuError('approval_mismatch', theirs);
      const same = is !== null && is.box.key === o.talk.box.key;
      if (!same || is.receives.some((x) => !receives.includes(x)))
        throw new XinuError('approval_mismatch', 'the window of the chat is another one now');
      if (holds !== undefined && oneLine(is.box.value) !== oneLine(holds))
        throw new XinuError('approval_mismatch', 'something else stands in the field of the chat');
      if (isSameTalk(chatOf(e), is, visit) !== 'same') throw new XinuError('approval_mismatch', OTHER_CHAT);
      const { seen, mine } = chatOf(this.#read(id));
      if (!o.isOwn && newLines(is.lines, seen, mine).said.some((l) => !isPassing(l))) {
        late = () => this.#took(id, is, visit);
        throw new XinuError('approval_mismatch', THEY_WROTE);
      }
      p.store().readTx((r) => requireSigned(p, r, id, ctx.approved?.target ?? {}));
      requireGoing(ctx);
    };
    /** Why the message stays here, when it is not because something has failed. */
    const stays = (error: unknown): Told | null => {
      const now = late?.();
      if (now !== undefined)
        return { is: 'held', e: now, why: chatOf(now).asks?.is === 'who' ? WHO_ASKS : THEY_WROTE };
      if (theirs !== null) return { is: 'theirs', e, why: theirs };
      return isSentByItself(error) ? { is: 'theirs', e, why: error.message } : null;
    };
    const { box } = o.talk;
    try {
      const typing = { kind: 'type', ref: box.ref, text, replace: true } as const;
      await p.browser().press(lease, o.look.map.snapshotId, typing, {
        ...{ check: requireSame, to: receives, talks: o.talk.numbers, signal: ctx.signal },
      });
    } catch (error) {
      const told = stays(error);
      if (told !== null) return told;
      if (isProvedUndone(error) || !(error instanceof XinuError)) throw error;
      // Something may have left by a way that nobody could hold.
      if (error.details?.['applied'] === 'unknown') throw error;
      // Words that only stand in the field have been said to nobody.
      throw new XinuError(error.code, error.message, { ...error.details, applied: false });
    }
    const { talk, map } = await this.#tabs.look(e, CHAT_PAGE);
    if (talk === undefined || oneLine(talk.box.value) !== oneLine(text))
      return no('the field of the chat did not take the words as they are, and nothing was sent');
    const act = talk.send === undefined ? enter(talk.box.ref) : click(talk.send.ref);
    this.#wrote(id, text);
    try {
      await p.browser().press(lease, map.snapshotId, act, {
        ...{ check: (now) => requireSame(now, text), to: receives, signal: ctx.signal },
        ...{ sends: true, talks: o.talk.numbers },
      });
    } catch (error) {
      const told = stays(error);
      if (told !== null) {
        this.#unwrote(id, text);
        return { ...told, e: this.#read(id) };
      }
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
    let [isIdle, isUntold] = [false, false];
    for (;;) {
      const look = await this.#look(id, ctx).then(
        (x) => x,
        () => null,
      );
      const waited = p.clock.elapsed() - start;
      if (look !== null) {
        const { facts, talk } = look.look;
        if (facts.pressed === 'held') this.#unwrote(id, o.text);
        requireLetOut(p, look.e, look.look);
        // It has opened a line at the press. Whatever went through that, nobody has seen it.
        if (facts.pressed === 'nothing' && (facts.lines ?? []).length > 0)
          throw new XinuError('tool_failed', HAS_LINE, { applied: 'unknown', because: HAS_LINE });
        if (facts.isAstray === true) {
          this.#unwrote(id, o.text);
          return { is: 'theirs', e: this.#read(id), why: ASTRAY };
        }
        // Many a window shows it at once, whatever the site says to it.
        if (isRefused(facts)) {
          this.#unwrote(id, o.text);
          const why = `the site refused the message (${facts.lastRequest?.status ?? 0})`;
          throw new XinuError('tool_failed', why, { applied: false });
        }
        const { mine, isOther } = chatOf(look.e);
        // Of another chat nothing that stands there tells of this message.
        const isShown = isOther !== true && lines.some((l) => !mine.includes(l));
        // The window can show what has not gone out.
        isUntold = facts.isUntold === true;
        if (isShown && !isUntold) return this.#done(id, { isShown, isTyped: o.isTyped, look: look.look });
        const isGone = talk === undefined || isOther === true;
        const isEmpty = isGone ? facts.pressed === 'seen' : oneLine(talk.box.value) === '';
        isIdle = talk !== undefined && !isEmpty && facts.pressed === 'nothing';
        if (isEmpty && !isUntold && waited >= EMPTY_MS)
          return this.#done(id, { isShown, isTyped: o.isTyped, look: look.look });
      }
      if (waited >= ECHO_MS || ctx.signal.aborted) break;
      await pause(p.clock, ECHO_LOOK_MS, ctx.signal);
    }
    const why = isIdle
      ? 'the words still stand in the field of the chat, and nothing was sent'
      : isUntold
        ? UNTOLD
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
