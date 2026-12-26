import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { automationsWhere } from '../scheduler/rows.ts';
import { SKILL_KEY, settingsOf } from '../skills/settings.ts';
import type { Parts } from './given.ts';
import { type Joined, join } from './join.ts';

/** What is new for one bot, by the place of each file below its folder. */
export interface Turn {
  /** Written at once. Null: the file goes. */
  writes: Map<string, string | null>;
  /** The whole files that the owner may take. */
  offers: Map<string, string>;
}
export interface TurnParts {
  /** As the bot was given it last. */
  given: Parts;
  /** All that stands in its folder now. */
  now: Parts;
  /** As it ships now. */
  ships: Parts;
  /** The skills and automations whose text the owner has signed, by the place of their folder. */
  signed: ReadonlySet<string>;
  /** Throws for a text that cannot stand there. */
  check: (part: string, text: string) => void;
}

/** A skill and an automation are one thing, however many files they have. Any other file is one by itself. */
export const thingOf = (part: string): string => /^(?:skills|automations)\/[^/]+/.exec(part)?.[0] ?? part;
const isFolder = (thing: string): boolean => thing.includes('/');

/**
 * What becomes of each thing of a bot (R-567). A thing is new as a whole or offered as a whole: half of a new skill beside
 * half of an old one is a third one that nobody has written.
 */
export function turnOf(o: TurnParts): Turn {
  const turn: Turn = { writes: new Map(), offers: new Map() };
  for (const thing of new Set([...o.given.keys(), ...o.ships.keys()].map(thingOf))) {
    const { writes, offers } = isFolder(thing) ? folder(o, thing) : file(o, thing);
    for (const [part, text] of writes) turn.writes.set(part, text);
    for (const [part, text] of offers) turn.offers.set(part, text);
  }
  return turn;
}

function file(o: TurnParts, part: string): Turn {
  const { text, offer } = joined(o, part);
  return {
    writes: new Map(text === undefined ? [] : [[part, text]]),
    offers: new Map(offer === undefined ? [] : [[part, offer]]),
  };
}

function folder(o: TurnParts, thing: string): Turn {
  const of = (parts: Parts): string[] => [...parts.keys()].filter((part) => thingOf(part) === thing);
  const [given, now, ships] = [of(o.given), of(o.now), of(o.ships)];
  const turn: Turn = { writes: new Map(), offers: new Map() };
  // The owner has taken it out.
  if (given.length > 0 && now.length === 0) return turn;
  // Something of theirs has the name of a new one.
  if (given.length === 0 && now.length > 0) return offered(o, ships);
  if (ships.length === 0) {
    // It goes when nobody has made it theirs, neither by a word, nor by a file less, nor by a signature.
    const isAsGiven =
      now.length === given.length && now.every((part) => o.now.get(part) === o.given.get(part));
    if (!o.signed.has(thing) && isAsGiven) for (const part of now) turn.writes.set(part, null);
    return turn;
  }
  const isAsked = o.signed.has(thing);
  const all = new Map([...new Set([...given, ...ships])].map((part) => [part, joined(o, part)] as const));
  if (isAsked || [...all.values()].some((j) => j.offer !== undefined)) {
    for (const [part, { text, offer }] of all) {
      const wanted = offer ?? text;
      if (typeof wanted === 'string') turn.offers.set(part, wanted);
    }
    return turn;
  }
  for (const [part, { text }] of all) if (text !== undefined) turn.writes.set(part, text);
  return turn;
}
const offered = (o: TurnParts, parts: readonly string[]): Turn => ({
  writes: new Map(),
  offers: new Map(
    parts.flatMap((part) => {
      const text = o.ships.get(part);
      return text === undefined || text === o.now.get(part) ? [] : [[part, text] as const];
    }),
  ),
});

/** What cannot stand once it is joined is offered as it ships. */
function joined(o: TurnParts, part: string): Joined {
  const ships = o.ships.get(part) ?? null;
  const j = join(part, { given: o.given.get(part) ?? null, now: o.now.get(part) ?? null, ships });
  try {
    for (const text of [j.text, j.offer]) if (typeof text === 'string') o.check(part, text);
    return j;
  } catch (e) {
    // The file of a bot holds its rights and its name as well, so of that one nothing is offered whole.
    if (!(e instanceof XinuError) || ships === null || part === 'BOT.yaml') throw e;
    return { offer: ships };
  }
}

/**
 * The automations and the skills of a bot whose text the owner has signed. A new text would stop them, so it waits for
 * the owner (rule 28).
 */
export function signedOf(r: Reader, bot: string): ReadonlySet<string> {
  const skills = `${SKILL_KEY}bot/${bot}:`;
  return new Set([
    ...automationsWhere(r, 'bot = ? AND approved_version IS NOT NULL', [bot]).map(
      (a) => `automations/${a.slug}`,
    ),
    ...[...settingsOf(r).keys()]
      .filter((key) => key.startsWith(skills))
      .map((key) => `skills/${key.slice(skills.length)}`),
  ]);
}
