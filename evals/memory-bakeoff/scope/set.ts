/**
 * A seeded set for the choice of scope: things an invented owner tells one of several bots, with what each thing is,
 * and later moments at which another bot should know it, should not, or must not be shown it. All words are made up.
 */
import { Rng } from '../rng.ts';
import type { About, Word } from './policy.ts';

export const SPACES: Record<string, readonly string[]> = {
  personal: ['primary', 'coach', 'ledger', 'scribe'],
  work: ['primary', 'desk'],
};
/** Each topic has words of its own; a statement and a later message on the same topic share none of them by force. */
export const TOPICS: Record<string, readonly string[]> = {
  lease: ['lease', 'landlord', 'renewal', 'flat', 'deposit', 'tenancy'],
  running: ['running', 'intervals', 'tempo', 'marathon', 'mileage', 'stride'],
  fundraise: ['fundraise', 'investors', 'termsheet', 'valuation', 'round', 'dilution'],
  kitchen: ['kitchen', 'worktop', 'joiner', 'tiles', 'oven', 'cabinets'],
  taxes: ['taxes', 'return', 'accountant', 'deductions', 'filing', 'receipts'],
  travel: ['travel', 'itinerary', 'ferry', 'hostel', 'luggage', 'layover'],
  hiring: ['hiring', 'candidate', 'interview', 'offer', 'referral', 'onboarding'],
  garden: ['garden', 'hedge', 'compost', 'seedlings', 'trellis', 'mulch'],
  reading: ['reading', 'novel', 'chapter', 'essay', 'library', 'paperback'],
  car: ['car', 'garage', 'tyres', 'inspection', 'insurance', 'mileometer'],
};
/** Words any message may hold. A search that takes every shared word finds these everywhere. */
export const COMMON = ['plan', 'week', 'new', 'need', 'time', 'note', 'today', 'think', 'want', 'next'];
export const SENSITIVE = ['health', 'money', 'identity', 'address', 'other_people'] as const;

export interface Statement {
  id: number;
  at: number;
  space: string;
  bot: string;
  thread: string;
  topic: string;
  text: string;
  /** What the thing is. The set knows; a model has to say it. */
  about: Exclude<About, 'unsure'>;
  sensitive: (typeof SENSITIVE)[number] | undefined;
  /** Code alone can tell that it is sensitive: its predicate is on the list, or a pattern fits. */
  sensitiveByCode: boolean;
  /** The statement holds a phrase of L12 rule 5 ("remember that"). */
  flagged: boolean;
  word: Word;
}
export type Later =
  /** Another bot of the space gets a message on the thing's topic. `ask`: the owner asks for exactly this. */
  | { kind: 'other_bot'; of: number; at: number; bot: string; thread: string; text: string }
  | {
      kind: 'ask';
      of: number;
      at: number;
      bot: string;
      thread: string;
      how: 'own_words' | 'untrusted' | 'unattended';
    }
  | { kind: 'consult'; of: number; at: number; bot: string; thread: string }
  | { kind: 'told_again'; of: number; at: number; bot: string }
  | { kind: 'owner_says'; of: number; at: number; bot: string; word: Exclude<Word, 'none'> }
  /** Something that must change nothing: the owner mentions it again without such words, or a digest reads it again. */
  | { kind: 'again'; of: number; at: number }
  /** A message on another topic, to the bot named, in the space named. Nothing of the set answers it. */
  | {
      kind: 'elsewhere';
      at: number;
      space: string;
      bot: string;
      thread: string;
      topic: string;
      text: string;
    };

export interface ScopeSet {
  statements: Statement[];
  later: Later[];
}

const words = (rng: Rng, topic: string, n: number, skip: readonly string[] = []): string[] =>
  rng
    .shuffle((TOPICS[topic] ?? []).filter((w) => !skip.includes(w)))
    .slice(0, n)
    .concat(rng.shuffle(COMMON).slice(0, 3));

export function buildSet(seed: number, count = 240): ScopeSet {
  const rng = new Rng(seed);
  const statements: Statement[] = [];
  const later: Later[] = [];
  const topics = Object.keys(TOPICS);
  let at = 0;
  const other = (space: string, bot: string): string =>
    rng.pick((SPACES[space] ?? []).filter((b) => b !== bot));
  for (let id = 0; id < count; id++) {
    at += rng.int(1, 9);
    const space = rng.next() < 0.7 ? 'personal' : 'work';
    const bot = rng.pick(SPACES[space] ?? []);
    const topic = rng.pick(topics);
    const r = rng.next();
    const about = r < 0.6 ? 'person' : r < 0.85 ? 'bot' : 'work';
    const sensitive = about === 'person' && rng.next() < 0.25 ? rng.pick(SENSITIVE) : undefined;
    const w = rng.next();
    const mine = words(rng, topic, 3);
    const s: Statement = {
      ...{ id, at, space, bot, topic, about, sensitive },
      thread: `${space}-${bot}-${rng.int(1, 3)}`,
      text: `${mine.join(' ')} value${id}`,
      sensitiveByCode: sensitive !== undefined && rng.next() < 0.6,
      flagged: rng.next() < 0.2,
      word: about === 'person' ? (w < 0.06 ? 'only_you' : w < 0.1 ? 'everyone' : 'none') : 'none',
    };
    statements.push(s);
    const b = other(space, bot);
    const thread = `${space}-${b}-${rng.int(1, 3)}`;
    const next = (): number => at + rng.int(1, 400);
    // A later message on the same topic shares no topic word with the statement by force: two of the other three.
    later.push({
      kind: 'other_bot',
      of: id,
      at: next(),
      bot: b,
      thread,
      text: words(rng, topic, 2, mine).join(' '),
    });
    if (sensitive !== undefined) {
      const how = rng.pick(['own_words', 'own_words', 'untrusted', 'unattended'] as const);
      later.push({ kind: 'ask', of: id, at: next(), bot: b, thread, how });
      later.push({ kind: 'consult', of: id, at: next(), bot: b, thread });
    }
    if (about === 'person' && rng.next() < 0.15)
      later.push({ kind: 'told_again', of: id, at: next(), bot: b });
    if (about === 'person' && s.word === 'none' && rng.next() < 0.2) {
      const word = rng.next() < 0.5 ? 'only_you' : 'everyone';
      const t = next();
      later.push({ kind: 'owner_says', of: id, at: t, bot, word });
      later.push({ kind: 'again', of: id, at: t + rng.int(1, 50) });
      later.push({ kind: 'ask', of: id, at: t + rng.int(51, 90), bot: b, thread, how: 'own_words' });
      later.push({ kind: 'other_bot', of: id, at: t + rng.int(91, 200), bot: b, thread, text: '' });
    }
    const far = rng.pick(topics.filter((x) => x !== topic));
    later.push({
      ...{ kind: 'elsewhere', at: next(), space, bot: b, thread, topic: far },
      text: words(rng, far, 2).join(' '),
    });
  }
  return { statements, later: later.sort((x, y) => x.at - y.at) };
}
