import {
  ARTICLE,
  ASKS,
  DUTCH_AND,
  DUTCH_JOBS,
  FOR_ME,
  GIVES,
  JOBS,
  POLITE,
  SAYS_WHICH,
  THEN,
  beginsOrder,
  goesOn,
  isAnd,
  wordsAt,
} from './doubt.ts';
import { OTHER_AFTER, isPasswordWord } from './cues.ts';
import { isOrdinary } from './ordinary.ts';
import { OTHER_WAY } from './phrases.ts';
import { NUMBER_WORDS, type Token, bare, isAddress, span, trimmed, wordSet } from './text.ts';

/*
 * "Sign in to shop.example.com with …": what stands behind the site can be the login for it, and far more often it is the
 * rest of an order: "for me and check my messages". Only what is given for the sign-in is a value.
 */

const SIGN_IN = /(?<!\p{L})(?:sign|log) ?in to$/iu;
/** The site itself is no value. */
export const isWhereToSignIn = (before: string, t: Token): boolean =>
  SIGN_IN.test(before) &&
  /^(?:https?:\/\/)?(?:[a-z\d](?:[a-z\d-]*[a-z\d])?\.)+[a-z]{2,}(?::\d+)?\/?[.,;!?]?$/i.test(t.text);

/** Any page of a site: "shop.example.com/orders?page=2". */
const PAGE = /^(?:https?:\/\/\S|(?:[a-z\d-]+\.)+[a-z]{2,}[:/?#])/i;
/** "…?key=peppermint": the address names what lets somebody in. A path alone is no sign, and goes on. */
const KEY_IN_IT =
  /[?&#;](?:[a-z]+[_-])?(?:key|token|password|passwd|pwd|pass|passcode|pin|code|secret)=([^&#;\s]+)/i;
function keyIn(t: Token): Token[] {
  const found = KEY_IN_IT.exec(t.text);
  if (found === null) return [];
  const start = t.start + found.index + found[0].length - found[1]!.length;
  return [trimmed({ text: found[1]!, start, end: start + found[1]!.length })];
}

/** What else a value is given with: "and put marigold in". Things are taken and tried all day. */
const PUTS = /^(?:as|put|key|punch|pop|paste)$/;
const TAKES = /^(?:take|try)$/;
/** Given for the sign-in itself, when it stands right behind the site: "with marigold". */
const BY = /^(?:with|using|mit|con|avec|com|met)$/;
const LOGS_IN = /^(?:log|sign|melde|logge)$/;
/** When or how it is to be done: nothing of what is given. */
const HOW = /^(?:again|first|quick|quickly|asap|later|today|tonight|tomorrow)$/;
const DEVICE = /^(?:phone|iphone|ipad|tablet|laptop|computer|desktop|pc|mac|macbook|browser)$/;
/** "With my work account", "use my usual login": the owner says which one, and no word of it. */
const OWN =
  /^(?:accounts?|logins?|profile|credentials|details|passwords?|e-?mail|username|address|card|one)$/;
/** With these a thought of its own begins: "because Kim wrote to me", "to check my messages". */
const SMALL = wordSet(
  'because if when whenever while before after so until once since as it its this these those all any every some no not too',
  'into onto over about up down out off or but what how where why him her them me us still instead your his their an',
);
/** Behind the thing that is typed: "type hello into the search box". */
const INTO = /^(?:in|into|to|on|onto|at|for|under)$/;
const isSmall = (word: string): boolean => SMALL.has(word) || SAYS_WHICH.test(word) || ARTICLE.test(word);
const isSecret = (word: string): boolean =>
  isPasswordWord(word) || /^(?:passcode|passphrase|pin|code|login)$/.test(word);
const gives = (word: string): boolean => (GIVES.test(word) && !TAKES.test(word)) || PUTS.test(word);

class Behind {
  readonly #list: readonly Token[];
  readonly #to: number;
  constructor(list: readonly Token[], to: number) {
    this.#list = list;
    this.#to = to;
  }

  #word(i: number): string {
    return i <= this.#to ? bare(this.#list[i]!.text) : '';
  }
  #isJoin(i: number): boolean {
    return i <= this.#to && (isAnd(this.#list[i]) || THEN.test(this.#word(i)) || this.#word(i) === DUTCH_AND);
  }
  #isBehindComma(i: number): boolean {
    return /,$/.test(this.#list[i - 1]?.text ?? '');
  }

  /** Where the value begins in what stands from `i` on. Null: nothing is given. */
  begins(i: number, isJoined = false): number | null {
    let joined = isJoined || this.#isBehindComma(i);
    for (; i <= this.#to; i++) {
      const [word, next] = [this.#word(i), this.#word(i + 1)];
      if (this.#isJoin(i)) joined = true;
      else if (/^(?:for|from)$/.test(word) && /^(?:me|us)$/.test(next)) i += 1;
      else if (/^(?:on|from|in)$/.test(word) && ARTICLE.test(next) && DEVICE.test(this.#word(i + 2))) i += 2;
      else if (!POLITE.test(word) && !HOW.test(word)) break;
      joined ||= this.#isBehindComma(i + 1);
    }
    if (i > this.#to) return null;
    const word = this.#word(i);
    if (gives(word)) return this.#given(i + 1, word);
    if (isSecret(word)) return this.#after(i, true);
    if (joined && ASKS.test(word)) return this.begins(i + 1, true);
    if (joined && ASKS.test(wordsAt(this.#list, i))) return this.begins(i + 2, true);
    if (isSmall(word)) return this.#passes(i);
    if (this.#isOrder(i, joined)) return this.#passes(i + 1, LOGS_IN.test(word));
    const end = this.#endOfRun(i);
    return this.#isPlainTalk(i, end) ? this.#passes(end + 1) : i;
  }

  /** "And check my orders", "and approve the request". "And marigold" is one word, and no order. */
  #isOrder(i: number, isJoined: boolean): boolean {
    const [word, next] = [this.#word(i), this.#word(i + 1)];
    const isJob = JOBS.has(word) || DUTCH_JOBS.has(word) || FOR_ME.test(word);
    if (next === '') return false;
    if (isJob) return isJoined || isSmall(next);
    if (!isJoined || !/^\p{Ll}+$/u.test(this.#list[i]!.text)) return false;
    return !this.#isBehindComma(i) || isSmall(next) || isOrdinary(next);
  }

  /** The words up to the next small one, or to the end of the thought. */
  #endOfRun(i: number): number {
    let end = i;
    while (end < this.#to && !/[,;]$/.test(this.#list[end]!.text)) {
      if (this.#isJoin(end + 1) || isSmall(this.#word(end + 1))) break;
      end++;
    }
    return end;
  }
  #isPlainTalk(from: number, to: number): boolean {
    return this.#list
      .slice(from, to + 1)
      .every((t) => isOrdinary(t.text) || OTHER_WAY.has(bare(t.text)) || DEVICE.test(bare(t.text)));
  }

  /** The end of "work account" in "with my work account and …". */
  #ownAccount(i: number): number | null {
    for (let k = i; k <= Math.min(this.#to, i + 2); k++) {
      if (isSmall(this.#word(k))) return null;
      if (!OWN.test(this.#word(k))) continue;
      const next = this.#word(k + 1);
      const isOver = next === '' || /[,;.!?]$/.test(this.#list[k]!.text) || this.#isJoin(k + 1);
      if (isOver || isSmall(next) || POLITE.test(next) || HOW.test(next)) return k;
    }
    return null;
  }

  /** Behind "with", "as", "use" or "enter". `by`: that word, where it is of the sign-in itself. */
  #given(i: number, by: string): number | null {
    let at = i;
    while (ARTICLE.test(this.#word(at))) at++;
    if (at > this.#to) return null;
    const own = this.#ownAccount(at);
    if (own !== null) return this.begins(own + 1);
    const word = this.#word(at);
    if (isSecret(word)) return this.#after(at, true);
    // "Use the search box", "with Google"
    const isWay = OTHER_WAY.has(word) && !NUMBER_WORDS.has(word);
    if (at > i || isSmall(word) || isWay) return this.#passes(at);
    const end = this.#endOfRun(at);
    if (BY.test(by)) return at;
    // "As robin" alone is a name.
    if (by === 'as' && end === at) return this.#passes(end + 1);
    const isPutSomewhere = INTO.test(this.#word(end + 1)) && ARTICLE.test(this.#word(end + 2));
    return isPutSomewhere || this.#isPlainTalk(at, end) ? this.#passes(end + 1) : at;
  }

  /** Behind "password": the value, unless something is only said of it. */
  #after(i: number, isGiven: boolean): number | null {
    let at = i + 1;
    while (/^(?:is|are)$/.test(this.#word(at)) || /^[:=]$/.test(this.#list[at]?.text ?? '')) at++;
    const word = this.#word(at);
    if (word === '') return null;
    const isSaidOfIt = isSmall(word) || this.#isJoin(at) || OTHER_AFTER.has(word);
    return isSaidOfIt || (!isGiven && isOrdinary(word)) ? this.#passes(at) : at;
  }

  /** Goes on through an order, up to a word for a password or to something else that is given. */
  #passes(from: number, isSignIn = false): number | null {
    for (let i = from; i <= this.#to; i++) {
      const word = this.#word(i);
      if (isSecret(word)) return this.#after(i, false);
      if (isSignIn && (word === 'as' || BY.test(word))) return this.#given(i + 1, word);
      const isNext = this.#isJoin(i) || this.#isBehindComma(i);
      if (isNext && gives(this.#word(this.#isJoin(i) ? i + 1 : i)))
        return this.#given(this.#isJoin(i) ? i + 2 : i + 1, '');
    }
    return null;
  }

  /** The last word that may be of the value: the order behind it is none. */
  ends(at: number): number {
    for (let i = at + 1; i <= this.#to; i++) {
      const isJob = goesOn(this.#list, i) === 'job';
      if (isJob && (!THEN.test(this.#word(i)) || beginsOrder(this.#list, i + 1))) return i - 1;
      if (this.#word(i) === 'to' && beginsOrder(this.#list, i + 1)) return i - 1;
    }
    return this.#to;
  }
}

/**
 * What is given for a sign-in, also in a question: "can you sign in to … with …?" Nobody can say which of these words is
 * the value, so all of them wait, up to the order behind them.
 */
export function givenForSite(
  text: string,
  list: readonly Token[],
  { from, to }: { from: number; to: number },
): Token[] {
  const behind = new Behind(list, to);
  for (let i = from + 1; i <= to; i++) {
    const before = text.slice(list[from]!.start, list[i - 1]!.end);
    if (!isWhereToSignIn(before, list[i]!) && !(SIGN_IN.test(before) && PAGE.test(list[i]!.text))) continue;
    const at = behind.begins(i + 1);
    const given = at === null ? [] : list.slice(at, behind.ends(at) + 1);
    return [
      ...keyIn(list[i]!),
      ...given.flatMap((t, n) => (isAddress(t.text) ? [] : [span(list, at! + n, at! + n)])),
    ];
  }
  return [];
}
