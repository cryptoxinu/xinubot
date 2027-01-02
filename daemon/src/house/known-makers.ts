import en from '../../../shared/grammar/house.en.json' with { type: 'json' };
import { wordsOf } from './grammar.ts';
import rows from './makers.json' with { type: 'json' };

// What large makers offer today, as it was read on the day that stands in each row (R-463), and the sentences of the
// owner that ask for it. Code answers them, with no request to a model.

/** `near`: code of ours speaks to its things at home, where that is open. `driver`, `local`, `cloud` and `home_assistant` are ways that exist and that no part of this build goes yet. */
export interface Route {
  by: 'matter' | 'account' | 'near' | 'driver' | 'local' | 'cloud' | 'home_assistant';
  /** What the way is, in a sentence. */
  says?: string;
  /** Only some of its things go this way, in a sentence. */
  some?: string;
  /** What he does before the last step, which code writes. */
  steps?: readonly string[];
  /** In Connections, for `account`, and for `near` where all things of a maker are one account. */
  service?: string;
}
export interface KnownMaker {
  name: string;
  /** How people call it, in small letters. The longer one goes first. */
  names: readonly string[];
  /** The name is a word of every day, so it counts only beside the word for a thing: "a Ring doorbell". */
  needsThing?: boolean;
  /** Names in `signs.json`. */
  signs?: readonly string[];
  /** The day on which somebody read what the maker says. */
  checked: string;
  /** In the order of R-467. */
  routes: readonly Route[];
  /** What is so beside the way, or in the place of one. */
  said?: string;
  /** Its own rules let nothing like Xinu Bot in, so `said` is the whole answer, wherever it is named. */
  refuses?: true;
  /** What works in its place, where things at home can be reached. */
  instead?: string;
}
export const KNOWN_MAKERS = rows as readonly KnownMaker[];

// Of two that begin alike the longer one stands first.
const HAVE = `i have got|i have|i've got|i got|i own|i bought|i just bought|i use|we have got|we have|we've got|there is|there are`;
const REACH = ['reach', 'control', 'use', 'work with', 'talk to', 'speak to', 'connect to', 'connect', 'add']
  .map((v) => `can you ${v}`)
  .join('|');
const KNOW = 'do you work with|do you support|do you know|does this work with';
const ADD = 'add|connect|set up|i want to add|i want to connect|how do i add|how do i connect';
const LEAD = new RegExp(`^(?:(?:hi|hey|hello|ok) (?:, )?)?(?:please )?(?:${HAVE}|${REACH}|${KNOW}|${ADD}) `);
const END =
  / (?:at home|here|too|also|as well|please|now|in (?:my|the|our) (?:house|home|flat|apartment)|\?|,)$/;
const BEFORE = /^(?:an?|the|my|our|some|any|these|those|new|old|older|few|two|three|four|five|six|\d+) /;

const KINDS = Object.values(en.kinds).flatMap((k) => [...k.one, ...k.many]);
/** Things as people call them, beside the kinds that the house has. */
const OTHERS =
  `device devices product products thing things accessory accessories app hub hubs bridge bridges gateway
  camera cameras doorbell doorbells alarm sensor sensors strip strips valve valves radiator tv smart led color colour
  colored robot vacuum cleaner mop button buttons remote remotes`.split(/\s+/);
const THING = new RegExp(
  `^(?:${[...KINDS, ...OTHERS].sort((a, b) => b.length - a.length).join('|')})(?: |$)`,
);
const FROM = /^(?:from|by|of|in|on|with|that speaks?|which speaks?) (?:the |my |our )?/;

function past(re: RegExp, text: string): string {
  let rest = text;
  while (re.test(rest)) rest = rest.replace(re, '');
  return rest;
}
/** The maker whose name the text begins with, and what is left behind it. */
function makerAt(text: string): { maker: KnownMaker; rest: string } | null {
  for (const maker of KNOWN_MAKERS)
    for (const name of maker.names)
      if (text === name || text.startsWith(`${name} `)) return { maker, rest: text.slice(name.length + 1) };
  return null;
}

/**
 * The maker that a sentence asks for or tells of: "I have a Dreame vacuum", "can you reach my Hue lamps?", "I have a lamp in
 * the Alexa app". Only a sentence that says nothing else counts. Any other goes to the model.
 */
export function makerAskedFor(text: string): KnownMaker | null {
  const said = past(END, wordsOf(text).join(' '));
  if (!LEAD.test(said)) return null;
  const about = past(BEFORE, said.replace(LEAD, ''));
  const first = makerAt(about);
  if (first !== null) {
    if (past(THING, first.rest) !== '') return null;
    return first.maker.needsThing === true && first.rest === '' ? null : first.maker;
  }
  const behind = past(THING, about);
  if (behind === about || !FROM.test(behind)) return null;
  const second = makerAt(behind.replace(FROM, ''));
  return second === null || past(THING, second.rest) !== '' ? null : second.maker;
}

/** Those that let nothing like Xinu Bot in and that are named in one of these texts. */
export function refusersIn(texts: readonly string[]): KnownMaker[] {
  const said = texts.map((text) => ` ${wordsOf(text).join(' ')} `);
  return KNOWN_MAKERS.filter(
    (m) => m.refuses === true && m.names.some((n) => said.some((text) => text.includes(` ${n} `))),
  );
}
