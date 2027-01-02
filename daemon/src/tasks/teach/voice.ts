import { STARTS_DO } from '../route/cues.ts';
import { STAND_IN } from '../route/spoken.ts';
import { nameIn } from '../../vault/replaced.ts';

/** The owner's words as the bot says them back: first person to second, and nothing else (R-386, point 6). */
const TURNED: Readonly<Record<string, string>> = {
  ...{ "i'm": "you're", "i've": "you've", "i'd": "you'd", "i'll": "you'll", i: 'you', me: 'you', my: 'your' },
  ...{ mine: 'yours', myself: 'yourself', we: 'you', us: 'you', our: 'your', ours: 'yours' },
  ...{ "we're": "you're", "we've": "you've", "we'd": "you'd", "we'll": "you'll", 'i am': 'you are' },
  ...{ 'i was': 'you were', 'am i': 'are you', you: 'me', your: 'my', yours: 'mine', "you're": "I'm" },
  ...{ 'you are': 'I am', yourself: 'myself' },
};
const WORDS = new RegExp(
  // A word inside an address, a name of a file or a stand-in is no word of a person: "point.me".
  `(?<![\\p{L}\\p{N}'.@/_-])(?:${Object.keys(TURNED)
    .sort((a, b) => b.length - a.length)
    .join('|')})(?![\\p{L}\\p{N}'@/_-]|\\.\\p{L})`,
  'giu',
);
/** "You" where the bot is the one who does it. */
const SUBJECT = /^(?:you|you're|you are)$/iu;

/** The vault says so of a password in words that it could not tell the end of (L80b). */
export const DOUBTFUL = ', may end sooner';
const NOUN = 'password|passcode|passphrase|pin|code|codes|number|login|key|username|user name|membership|id';
const SHOWN = new RegExp(
  `(?:(?<!\\p{L})(?:the|my|our|your|this|that) )?(?:(?<!\\p{L})(${NOUN})(?: is| to|:)? )?${STAND_IN.source}`,
  'giu',
);
const nameOf = (title: string): string => nameIn(title.replace(DOUBTFUL, '').replace(/ ending \S+$/u, ''));
/** A value of the vault as a person says it: "your password for point.me", "your company code". */
export const withoutStandIns = (words: string): string =>
  words.replace(SHOWN, (_all, noun: string | undefined, title: string) => {
    const name = nameOf(title);
    const small = name.toLowerCase();
    const said = noun?.toLowerCase();
    if (name === '' || small === said) return `your ${said ?? 'codes'}`;
    if (new RegExp(`(?:${NOUN})$`, 'iu').test(name))
      return `your ${/^\p{Lu}\p{Ll}+(?: \p{Ll}+)*$/u.test(name) ? small : name}`;
    return `your ${said ?? 'codes'} for ${name}`;
  });
/** An item as these words speak of it: "the password is [vault: Log, point.me]" is "your password for point.me". */
export function itemIn(words: string, title: string): string {
  const beside = [...words.matchAll(SHOWN)].find((m) => m[2]?.replace(DOUBTFUL, '').trim() === title);
  return withoutStandIns(beside?.[0] ?? `[vault: ${title}]`).trim();
}

export function voiced(words: string): string {
  // What stands inside a stand-in is a name, and no word of anybody.
  const names: string[] = [];
  const held = words.replace(STAND_IN, (x) => `\uE000${names.push(x) - 1}\uE001`);
  return withoutStandIns(
    turned(held).replace(/\uE000(\d+)\uE001/gu, (_, n: string) => names[Number(n)] ?? ''),
  );
}
function turned(words: string): string {
  const plain = words.replace(/[’‘]/g, "'");
  return plain.replace(WORDS, (w, at: number) => {
    const small = w.toLowerCase();
    const next = plain.slice(at + w.length);
    // "You should", "you check": I. "I ask you": me.
    const does =
      SUBJECT.test(w) && /^\s+(?!(?:to|for|about|that|with|and|or|a|an|the|my|if|when)\b)\p{L}/u.test(next);
    const isStart = at === 0 || /[.!?]\s+$/u.test(plain.slice(0, at));
    const turned =
      does && small === 'you' && (isStart || /[,;]\s*$/u.test(plain.slice(0, at)))
        ? 'I'
        : (TURNED[small] ?? w);
    return isStart ? turned.charAt(0).toUpperCase() + turned.slice(1) : turned;
  });
}

const line = (s: string): string => s.replace(/\s+/g, ' ').trim();
const upper = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
const bare = (s: string): string => line(s).replace(/^[\s,;:]+|[\s,;:.!]+$/gu, '');
const SOFT =
  /^(?:(?:and|also|please|oh|ok|okay|no(?=,)|so|actually|but(?! not)|from now on|going forward|in future|in the future)[ ,]+)+|[ ,]+(?:please|from now on|in future|in the future|any ?more|any longer|too|as well|always|ever)$/giu;
const without = (s: string): string => {
  let out = bare(s);
  for (let last = ''; last !== out;) {
    last = out;
    out = bare(out.replace(SOFT, ''));
  }
  return out;
};

/** A rule or a change as the bot confirms it: "No basic economy from now on." (R-371, point 7). */
export function confirmed(words: string): string {
  const core = without(words);
  const left =
    /^(?:always )?(?:skip|leave out|exclude|drop|remove|forget(?: about)?|delete|take out|get rid of|avoid|ignore|no more|not|no|without|stop (?:using|checking|showing(?: me)?|looking at|including)|(?:never|don't|do not) (?:ever )?(?:show(?: me)?|include|take|use|look at|check|suggest|give me|pick|offer(?: me)?)(?: any(?:thing)?(?: with)?)?) (.+)$/iu.exec(
      core.replace(/[’‘]/g, "'"),
    )?.[1];
  if (left !== undefined) {
    const what = without(left).replace(/^(?:the|a|an|any|all|my|your)\s+/iu, '');
    const nothing = /^(?:anything|everything)\s+(.+)$/iu.exec(what)?.[1];
    const said = nothing === undefined ? `No ${turnedInside(what)}` : `Nothing ${turnedInside(nothing)}`;
    return `${said} from now on.`;
  }
  const added = /^(?:also )?(?:check|look at|look on|add|include|use|search|take)(?: also)? (.+)$/iu.exec(
    core,
  )?.[1];
  if (added !== undefined && /(?<!\p{L})(?:also|too|as well|add|include)(?!\p{L})/iu.test(words))
    return `${upper(turnedInside(without(added).replace(/ (?:to|in|on|for) (?:the|this|that|your|my) (?:\p{L}+ ){0,3}(?:list|search|task)$/iu, '')))} too from now on.`;
  if (/(?<!\p{L})(?:also|too|as well|plus)(?!\p{L})/iu.test(words) && core.split(' ').length <= 4)
    return `${upper(turnedInside(core))} too from now on.`;
  return `From now on: ${lowerFirst(voiced(core))}.`;
}
/** A rule may open with one of these alone, and then it is an order. "Price under 900" and "rate above 4" are none. */
const ORDERS =
  /^(?:skip|leave|exclude|include|show|check|use|ask|compare|sort|keep|give|take|avoid|ignore|tell|send|pick|prefer|add)(?!\p{L})/iu;
/**
 * A rule as a line of the note, where the bot says what it does: "I skip basic economy" (R-386, point 2). One that orders
 * nothing stays as it was said: "Never more than 10 hours".
 */
export function ownRule(words: string): string {
  const said = voiced(words.replace(/[’‘]/g, "'"));
  const opens = /^(always|never|don't|do not|only) +/iu.exec(said);
  const rest = said.slice(opens?.[0].length ?? 0);
  const isOrder = opens === null ? ORDERS.test(rest) : STARTS_DO.test(rest.toLowerCase());
  if (!isOrder || /^be(?!\p{L})/iu.test(rest)) return said;
  const how = opens?.[1]?.toLowerCase() ?? 'always';
  return `I ${how === 'always' ? '' : `${how} `}${rest.charAt(0).toLowerCase()}${rest.slice(1)}`;
}
const TO_ALL =
  /^(?:(?:hey|hi|ok|okay|listen|attention|note)[ ,]+)*(?:all of you(?: bots)?|all (?:my |the )?bots|every (?:one of you|bot|one)|everyone|everybody|you all|y'all|you guys|team|guys|ihr alle|alle bots)(?: here)?(?:\s*[,:–—-]\s*|\s+(?=(?:always|never|please|should|must|has to|have to)\b))|[ ,]+(?:all of you|every one of you|you all|everyone)$/giu;
/** A rule of every bot without the words that call them. */
export function forAll(words: string): string {
  const rest = without(
    words
      .trim()
      .replace(/[.!]+$/u, '')
      .replace(TO_ALL, ''),
  );
  return rest.charAt(0).toUpperCase() + rest.slice(1);
}
/** The same for a rule of every bot, which is not said by one of them for itself. */
export const confirmedForAll = (words: string): string =>
  `For every bot from now on: ${lowerFirst(voiced(forAll(words)))}.`;
/** Turned as inside a sentence: the first letter stays as the owner wrote it. */
const turnedInside = (s: string): string => voiced(`, ${s}`).slice(2);
/** The first word of a sentence, small in the middle of one, unless it may be a name. */
const lowerFirst = (s: string): string => {
  const [first = ''] = s.split(' ');
  const small = first.toLowerCase();
  const isPlain = STARTS_DO.test(s.toLowerCase()) || PLAIN.has(small);
  return isPlain && first !== 'I' ? small + s.slice(first.length) : s;
};
const PLAIN = new Set(
  `the a an always never only no not if when whenever prices results for in on at with use put it they them your my
  nothing everything every each all more less please from first last then`.split(/\s+/),
);
