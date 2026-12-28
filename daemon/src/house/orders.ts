import type { MessageBlock } from '@xinu/proto';
import { orderRun } from '../engine/again.ts';
import { type Reader, findRun } from '../engine/rows.ts';
import { FORWARDED } from '../memory/pass/own-words.ts';
import { saidIn } from '../runtime/history.ts';
import { messageParts } from '../runtime/input.ts';
import type { Target } from './acts.ts';
import { languageOf } from './commands.ts';
import { type Language, Phrases, type Words, wordsOf } from './grammar.ts';
import type { House } from './house.ts';
import type { Kind } from './model.ts';
import { Names } from './names.ts';
import { readParts } from './rows.ts';

/**
 * Whether the owner has ordered an act that needs their signature (R-709). `ordered`: in words that name the thing and
 * say to do it now, so what they have chosen for it counts. `perhaps`: they speak of it, and their signature settles it.
 * `not`: nothing of theirs asks for it, and something that was read beside it may.
 */
export type Order = 'ordered' | 'perhaps' | 'not';

/** Of the owner's words, for finding the names in them. */
const MOST_WORDS = 200;
const LONGEST_NAME = 6;
/** Beside a yes, for "yes, for the plumber": with more words it is another wish. */
const MOST_BESIDE_YES = 3;

const phrases = (text: string): Phrases => new Phrases(text.split('|'));
/** These say by themselves what is to be done. */
const UNLOCKS = phrases('unlock|unlocking|unlocks|unlocked|unbolt|unbolted|unlatch|unlatched');
const DISARMS = phrases('disarm|disarming|disarms|disarmed');
/** These do only beside the thing that they are about: one opens a mail too. */
const OPENS = phrases('open|open up|opening|opens|raise|lift|roll up');
const OPENED = phrases('open|opened|up');
const SETS = phrases(
  'turn|switch|put|set|make|get|have|flip|power|bring|start|run|heat|warm|boil|preheat|cook|disable|kill|deactivate',
);
const HEATS = phrases(
  'heat|heating|warm|warmer|hot|hotter|boil|preheat|cook|start|run|cold|degrees|temperature',
);
const ON = phrases('on|up|open|running');
const OFF = phrases('off|down|disable|kill|deactivate|closed|shut');
const IS_OFF: ReadonlySet<unknown> = new Set(['off', 'disarmed']);
/** Things that are opened, for a sentence that calls none by its name. */
const WAYS_IN = phrases('door|doors|gate|garage|entrance|shutter');
/** What follows an "open" that is about what was named before it. */
const NO_OTHER: ReadonlySet<string | undefined> = new Set([
  undefined,
  'it',
  'up',
  'for',
  'please',
  'now',
  'to',
]);
const LETS = phrases('let|letting|buzz');
const NOT = phrases("don't|dont|do not|never|not|no|without|except|cannot|can't|won't|shouldn't|stop");
/** Somebody else's words are told, or it is a matter of later: then the owner's signature says what they mean. */
const TOLD = phrases('says|said|say|told|tells|asks|asked|wants|wanted|wrote|writes|whether');
const LATER = phrases(
  'when|whenever|if|once|after|before|until|till|unless|while|tomorrow|tonight|later|every|soon|as soon as',
);
const DAY = /^(?:mon|tues|wednes|thurs|fri|satur|sun)days?$/;
const TIMED = phrases('at|in|by|from');
const TIME = /^(?:\d.*|noon|midnight|night|an?|half|five|six|seven|eight|nine|ten|eleven|twelve)$/;
const ASKS = phrases(
  'who|whose|what|which|why|how|where|when|did|do|does|is|are|was|were|has|have|had|am|should|shall|would|will|can|could|may|might',
);
const YES = phrases(
  'yes|yeah|yep|yup|sure|ok|okay|do it|do that|do so|go ahead|go on|please do|again|try again|retry|correct|exactly|of course|definitely|absolutely',
);
const JOINS: ReadonlySet<string> = new Set([',', 'and', 'so', 'then', 'but', 'or']);
const ENDS: ReadonlySet<string> = new Set(['.', '!', '?', ';', ':']);
/** Before an order, beside the words that every other sentence for the house may begin with. */
const LEAD = ["don't forget to", 'so', 'and', 'then', 'go and'];

export interface OrderAt {
  house: House;
  runId: string;
  /** Whether text that is not the owner's has been read beside their words. */
  isMarked: boolean;
}

/**
 * The one place that says whether the owner has ordered something at home. What a device calls itself and what plays on it
 * give no order here and take none away: only what the owner typed or spoke is read. The port of the lock, `ownerOrder`,
 * takes its place in this function.
 */
export function orderOf(r: Reader, at: OrderAt, target: Target): Order {
  const { said, isAbove } = wordsAround(r, at.runId);
  const names = namesOf(at.house, r);
  if (!at.isMarked) return !isAbove && namedBy(names, wordsOf(said)).has(target.part) ? 'ordered' : 'perhaps';
  const wish = new Wish(r, names, target);
  const found = wish.read(said);
  if (found !== 'not') return isAbove ? 'perhaps' : found;
  return wish.isYes(said) && before(r, at.runId).some((text) => wish.speaksOf(text)) ? 'perhaps' : 'not';
}

/**
 * Whether it is the owner whom a bot follows here, for what needs no signature: a light, music, a scene. Their message is
 * enough, also one that names nothing, as "make it cosy" does. In a run that has read a page or a mail, or whose message
 * brings a text along, that could be what asks for it: then their own words have to speak of something at home.
 */
export function isTheirWish(r: Reader, { house, runId }: Omit<OrderAt, 'isMarked'>): boolean {
  const { said } = wordsAround(r, runId);
  if (said.trim() === '') return false;
  return !hasReadOther(r, runId) || speaksOfHouse(namesOf(house, r), wordsOf(said));
}
/** Whether this run, or one above it, has read what somebody else wrote. What a device calls itself does not count. */
function hasReadOther(r: Reader, runId: string): boolean {
  const reads = r.prepare(
    `SELECT 1 AS n FROM steps WHERE run_id = ? AND kind = 'tool' AND tool IS NOT 'house'
       AND labels ->> '$.untrusted' = 1 AND ifnull(labels ->> '$.ownFiles', 0) = 0 LIMIT 1`,
  );
  for (let run = findRun(r, runId); run !== null; run = findRun(r, run.parentId)) {
    if (reads.get([run.id]) !== undefined || bringsOther(r, run.id)) return true;
    if (run.parentId === undefined) break;
  }
  return false;
}
const bringsOther = (r: Reader, runId: string): boolean =>
  messagesOf(r, runId).some((blocks) => {
    const said = saidIn(messageParts(JSON.parse(blocks) as MessageBlock[]));
    return said.some((s) => s.by === 'pasted') || FORWARDED.test(ownIn(blocks));
  });
/** Whether words name a thing, a room, a kind or a scene of the house. "Everything" can be anything. */
function speaksOfHouse(names: Names, said: Words): boolean {
  const words = said.slice(0, MOST_WORDS);
  return words.some((_, from) =>
    Array.from({ length: Math.min(LONGEST_NAME, words.length - from) }, (__, n) =>
      words.slice(from, from + n + 1),
    ).some((phrase) => {
      const m = names.resolve(phrase);
      return (m !== null && !('how' in m && m.how === 'everything')) || names.scene(phrase) !== null;
    }),
  );
}

/** What the owner typed or spoke in this run. */
export const ownWords = (r: Reader, runId: string): string => messagesOf(r, runId).map(ownIn).join('\n');
const messagesOf = (r: Reader, runId: string): string[] =>
  r
    .prepare(
      `SELECT blocks FROM messages WHERE run_id IN (?1, ${orderRun('?1')}) AND role = 'owner' ORDER BY n`,
    )
    .all([runId])
    .map((m) => String(m['blocks']));
function ownIn(blocks: string): string {
  return saidIn(messageParts(JSON.parse(blocks) as MessageBlock[]))
    .filter((s) => s.by === 'owner')
    .map((s) => s.text)
    .join('\n');
}
/** The same, or for a run that a bot was given by another one what began the work. */
function wordsAround(r: Reader, runId: string): { said: string; isAbove: boolean } {
  let isAbove = false;
  for (let run = findRun(r, runId); run !== null; isAbove = true) {
    const said = ownWords(r, run.id);
    if (said.trim() !== '' || run.parentId === undefined) return { said: without(said), isAbove };
    run = findRun(r, run.parentId);
  }
  return { said: '', isAbove };
}
/** Without a mail that they forwarded in what they typed. */
function without(said: string): string {
  const mail = FORWARDED.exec(said);
  return mail === null ? said : said.slice(0, mail.index);
}
/** The last words of the bot and of the owner before this run. */
function before(r: Reader, runId: string): string[] {
  const last = r.prepare(
    `SELECT blocks FROM messages WHERE role = ?2 AND thread_id = (SELECT thread_id FROM runs WHERE id = ?1)
       AND n < (SELECT min(n) FROM messages WHERE run_id IN (?1, ${orderRun('?1')}) AND role = 'owner')
     ORDER BY n DESC LIMIT 1`,
  );
  const textOf = (blocks: string): string =>
    (JSON.parse(blocks) as MessageBlock[]).flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n');
  const [bot, owner] = [last.get([runId, 'bot']), last.get([runId, 'owner'])];
  return [
    ...(bot === undefined ? [] : [textOf(String(bot['blocks']))]),
    ...(owner === undefined ? [] : [without(ownIn(String(owner['blocks'])))]),
  ];
}

/** The parts that a text of the owner's names: by their name, by a room with a kind, by a group, or as "all the lights". */
export const namedIn = (house: House, r: Reader, said: string): Set<string> =>
  namedBy(namesOf(house, r), wordsOf(said));
const namesOf = (house: House, r: Reader): Names => new Names(house.view(r), languageOf('en'));
const namedBy = (names: Names, said: Words): Set<string> =>
  new Set(callsIn(names, said).flatMap((c) => c.parts));
/** Words in a sentence that call something, from the word `from` up to the word `to`. */
interface Call {
  from: number;
  to: number;
  parts: readonly string[];
}
function callsIn(names: Names, said: Words): Call[] {
  const words = said.slice(0, MOST_WORDS);
  const found: Call[] = [];
  for (let from = 0; from < words.length; from++)
    for (let n = 1; n <= LONGEST_NAME && from + n <= words.length; n++) {
      const m = names.resolve(words.slice(from, from + n));
      if (m === null || ('how' in m && m.how === 'room')) continue;
      // A room by itself names none of the things in it.
      found.push({ from, to: from + n, parts: 'ask' in m ? m.ask : m.parts });
    }
  return found;
}

interface Sentence {
  words: string[];
  isQuestion: boolean;
}
function sentencesOf(text: string): Sentence[] {
  const out: Sentence[] = [];
  for (const line of text.split('\n')) {
    let words: string[] = [];
    // The last mark of a line tells a question from an order, and `wordsOf` leaves out the others.
    for (const w of [...wordsOf(line), '.'])
      if (ENDS.has(w)) {
        if (words.length > 0) out.push({ words, isQuestion: w === '?' });
        words = [];
      } else words = [...words, w];
  }
  return out;
}

/** One act that needs a signature, and how the owner speaks of it. */
class Wish {
  readonly #names: Names;
  readonly #target: Target;
  readonly #kind: Kind;
  /** What else opens, or could be set to the same. */
  readonly #others: ReadonlySet<string>;
  /** The name of the thing itself, which orders nothing when somebody only says it. */
  readonly #name: Phrases;
  readonly #l: Language = languageOf('en');
  readonly #lead: Phrases;
  readonly #isWayIn: boolean;
  readonly #isOff: boolean;

  constructor(r: Reader, names: Names, target: Target) {
    const parts = readParts(r);
    const mine = parts.find((p) => p.id === target.part);
    [this.#names, this.#target, this.#kind] = [names, target, mine?.kind ?? 'other'];
    this.#others = new Set(
      parts
        .filter((p) => p.id !== target.part)
        .filter((p) => p.class === 'guarded' || p.abilities.includes(target.ability))
        .map((p) => p.id),
    );
    this.#name = new Phrases([wordsOf(mine?.name ?? '').join(' ')]);
    this.#isWayIn = target.ability === 'lock' || target.ability === 'cover' || this.#kind === 'valve';
    this.#isOff = IS_OFF.has(target.value);
    const { greet, please, wish, ask, sure, noise } = this.#l.g;
    this.#lead = new Phrases([...greet, ...please, ...wish, ...ask, ...sure, ...noise, ...LEAD]);
  }

  read(said: string): Order {
    const found = sentencesOf(said).map((s) => this.#sentence(s));
    return found.includes('ordered') ? 'ordered' : found.includes('perhaps') ? 'perhaps' : 'not';
  }
  /** Whether a text speaks of this act at all, as a question of the bot does. */
  speaksOf = (text: string): boolean => sentencesOf(text).some(({ words }) => this.#speaks(words));
  isYes(said: string): boolean {
    const words = wordsOf(said).filter((w) => !ENDS.has(w) && w !== ',');
    const n = YES.at(words, 0);
    return !NOT.isIn(words) && n > 0 && words.length - n <= MOST_BESIDE_YES;
  }

  #sentence({ words, isQuestion }: Sentence): Order {
    const isOpen = LATER.isIn(words) || TOLD.isIn(words) || words.some((_, i) => isTime(words, i));
    let isPerhaps = false;
    let goesOn = false;
    for (const clause of clausesOf(words)) {
      const order = untilNot(this.#bare(clause));
      const isOrder = this.#isOrder(order);
      // "Unlock the front door and the gate": the second thing has the verb of the first.
      goesOn = isOrder || (goesOn && order.length <= LONGEST_NAME && this.#about(order) === 'this');
      if (!goesOn) continue;
      const about = this.#about(order);
      if (about === 'this' && !isOpen) return 'ordered';
      isPerhaps ||= about === 'this' || (about === 'none' && this.#isPlain(order));
    }
    if (isPerhaps) return 'perhaps';
    const first = this.#bare(words);
    const isWish = this.#l.of(this.#l.g.want).at(first, 0) > 0 || LATER.at(first, 0) > 0;
    if (NOT.isIn(words) || (!isWish && (isQuestion || ASKS.at(first, 0) > 0))) return 'not';
    return this.#speaks(words) ? 'perhaps' : 'not';
  }

  /** Without "hey", "please" and "could you". */
  #bare(words: Words): string[] {
    let at = 0;
    for (let n = 1; n > 0; at += n) n = this.#lead.at(words, at);
    return words.slice(at);
  }
  /** Whether words begin by telling somebody to do it. */
  #isOrder(words: Words): boolean {
    if (this.#isClear(words) || (this.#isWayIn && OPENS.at(words, 0) > 0)) return true;
    return this.#target.ability !== 'lock' && SETS.at(words, 0) > 0 && this.#isThere(words);
  }
  #isClear = (words: Words): boolean =>
    (this.#isWayIn && (UNLOCKS.at(words, 0) > 0 || isLettingIn(words))) ||
    (this.#isOff && DISARMS.at(words, 0) > 0);
  /** Whether they say what it is to be. */
  #isThere = (words: Words): boolean =>
    this.#isOff
      ? OFF.isIn(words)
      : !OFF.isIn(words) && (ON.isIn(words) || HEATS.isIn(words) || words.some((w) => /^\d/.test(w)));
  /** An order that names nothing is one for this only when its words can mean little else. */
  #isPlain = (order: Words): boolean => this.#isClear(order) || this.#hasNoun(order);

  /** Whether words speak of the act in any form, and of no other thing. */
  #speaks(all: Words): boolean {
    const about = this.#about(all);
    if (about === 'another') return false;
    const isKnown = about === 'this' || this.#hasNoun(all);
    return clausesOf(all).some((clause) => {
      const words = this.#withoutName(clause);
      if (this.#isWayIn && UNLOCKS.isIn(words)) return true;
      if (this.#isOff && DISARMS.isIn(words)) return true;
      if (!isKnown) return false;
      const isHere = this.#about(clause) === 'this' || this.#hasNoun(clause);
      const says = (p: Phrases): boolean =>
        words.some((_, i) => {
          const n = p.at(words, i);
          return n > 0 && (isHere || NO_OTHER.has(words[i + n]));
        });
      return this.#isWayIn ? says(OPENS) || says(OPENED) : isHere && this.#isThere(words);
    });
  }
  #hasNoun(words: Words): boolean {
    const its = this.#l.g.kinds[this.#kind];
    if (its !== undefined && [its.one, its.many].some((list) => this.#l.of(list).isIn(words))) return true;
    if (this.#isWayIn && WAYS_IN.isIn(words)) return true;
    return this.#target.ability === 'target' && HEATS.isIn(words);
  }
  #about(words: Words): 'this' | 'another' | 'none' {
    const calls = callsIn(this.#names, words);
    const isOther = (c: Call): boolean => c.parts.length > 0 && c.parts.every((id) => this.#others.has(id));
    // The "door" in "the garage door" is no front door.
    const isInside = (c: Call): boolean =>
      calls.some((x) => x.from <= c.from && x.to >= c.to && x.to - x.from > c.to - c.from && isOther(x));
    if (calls.some((c) => c.parts.includes(this.#target.part) && !isInside(c))) return 'this';
    return calls.some((c) => c.parts.some((id) => this.#others.has(id))) ? 'another' : 'none';
  }
  #withoutName(words: Words): string[] {
    const at = words.findIndex((_, i) => this.#name.at(words, i) > 0);
    return at < 0 ? [...words] : [...words.slice(0, at), ...words.slice(at + this.#name.at(words, at))];
  }
}

const isTime = (words: Words, i: number): boolean =>
  DAY.test(words[i] ?? '') || (TIMED.has(words[i] ?? '') && TIME.test(words[i + 1] ?? ''));
/** "Open the garage, not the front door" says nothing for the second one. */
function untilNot(words: Words): string[] {
  const at = words.findIndex((_, i) => NOT.at(words, i) > 0);
  return at < 0 ? [...words] : words.slice(0, at);
}
/** "Let the plumber in", and not "let me know in the morning". */
function isLettingIn(words: Words): boolean {
  if (LETS.at(words, 0) === 0) return false;
  const at = words.indexOf('in');
  return at > 1 && at <= LONGEST_NAME && !words.slice(0, at).includes('know');
}
function clausesOf(words: Words): string[][] {
  const out: string[][] = [[]];
  for (const w of words)
    if (JOINS.has(w)) out.push([]);
    else out.at(-1)?.push(w);
  return out.filter((c) => c.length > 0);
}
