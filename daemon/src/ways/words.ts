import { outsideName } from '../policy/outside-name.ts';
import { type Key, type Said, type Sign, type Way, kindOf } from './types.ts';

/** `you`: on the page of the owner. `they`: in the notes of a run. */
export type Who = 'you' | 'they';
export type NameOf = (entityId: string) => string | null;

const DAYS = ['Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays', 'Sundays'];
/** What a bot wants to do, in words of ours. Of an operation that is not here nothing is learned. */
export const DOES: Readonly<Record<string, string>> = {
  'calendar.create': 'add an event',
  'calendar.update': 'change an event',
  'calendar.delete': 'delete an event',
  'calendar.respond': 'answer an invitation',
  'mail.archive': 'archive a mail',
  'mail.trash': 'put a mail in the bin',
  'files.write': 'write a file',
  'files.edit': 'change a file',
  'files.move': 'move a file',
  'files.trash': 'put a file in the bin',
  'shell.run': 'run a command',
  'browser.act': 'press or type on a site',
  'errand.submit': 'send a form',
  'bot_admin.create': 'make a new bot',
  'schedule.create': 'start something regular',
};
const SUGGESTS: Readonly<Record<string, string>> = {
  ...{ fact: 'something to remember', memory_file: 'a change of my notes', soul: 'a change of how I am' },
  ...{ skill: 'a skill', voice_rule: 'a rule for how you write', audience: 'who may know something' },
  ...{ rule: 'a rule', automation: 'something regular', bot: 'a new bot', exemplar: 'a text to learn from' },
  ...{ recipe: 'a recipe', tracker_field: 'a new field in a log', home_edit: 'a change of my files' },
  extension: 'a plug-in',
};
export const suggests = (kind: string): string | null => SUGGESTS[kind] ?? null;

const PRICES: Readonly<Record<string, string>> = {
  ...{ low: 'take the cheapest', middle: 'take one in the middle', high: 'take the dearest' },
};
const two = (n: number): string => String(n).padStart(2, '0');
export const clockOf = (minutes: number): string => `${two(Math.floor(minutes / 60))}:${two(minutes % 60)}`;
const lengthOf = (minutes: number): string => (minutes === 60 ? 'one hour' : `${minutes} minutes`);
const money = (n: number, currency: string): string => `${Number(n.toFixed(2))} ${currency.toUpperCase()}`;
const times = (n: number): string => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);
const personIn = (k: Key, nameOf: NameOf): string | null => {
  const name = k.person === undefined ? '' : nameOf(k.person);
  return name === null ? null : outsideName(name, 60);
};

/** What a way says, as a clause behind "you" or "they". Null: the person is not there any more. */
function clause(w: Way, whom: string): string | null {
  const { key, side, limit = 0 } = w;
  const yes = side === 'yes';
  const part = key.part ?? '';
  switch (key.name) {
    case 'start':
      return `take no meetings before ${clockOf(limit)}`;
    case 'end':
      return `take no meetings that begin at ${clockOf(limit)} or later`;
    case 'day':
      return `take ${yes ? '' : 'no '}meetings on ${DAYS[Number(part) - 1] ?? 'that day'}`;
    case 'length':
      return `make meetings ${lengthOf(Number(side))} long`;
    case 'meets':
      return yes ? `take the meetings with ${whom}` : `turn down meetings with ${whom}`;
    case 'amount':
      return `turn down prices of ${money(limit, part)} and more`;
    case 'price':
      return PRICES[side] === undefined ? null : `${PRICES[side]} when there are several prices`;
    case 'speed':
      return (
        {
          hour: `answer ${whom} within the hour`,
          day: `answer ${whom} on the same day`,
          later: `let ${whom} wait for more than a day`,
        }[side] ?? null
      );
    case 'left':
      return yes ? `answer the messages from ${whom}` : `leave messages from ${whom} without an answer`;
    case 'words':
      return `make drafts ${whom === '' ? '' : `to ${whom} `}${side === 'shorter' ? 'shorter' : 'longer'}`;
    case 'do':
      return DOES[part] === undefined ? null : `say ${side} when a bot wants to ${DOES[part]}`;
    case 'each':
      return 'want to be asked each time, and pass over "always"';
    case 'suggest':
      return SUGGESTS[part] === undefined
        ? null
        : `${yes ? 'accept' : 'reject'} it when a bot suggests ${SUGGESTS[part]}`;
    case 'takes':
      return 'take over the computer themselves when it gets difficult';
    // Only the owner says these, in words of their own.
    case 'gaps':
    case 'first':
    case 'waits':
    case 'always':
    case 'unsure':
    case 'risk':
      return null;
  }
}

/** "You take no meetings before 10:00." Null when nobody of that name is there any more. */
export function sentence(w: Way, who: Who, nameOf: NameOf): string | null {
  const whom = personIn(w.key, nameOf);
  if (whom === null) return null;
  const said = clause(w, whom);
  if (said === null) return null;
  const [start, own] = who === 'you' ? ['You', 'yourself'] : ['They', 'themselves'];
  return `${start} ${said.replace('themselves', own)}.`;
}

/** What it rests on, as counts: "4 of 4 times, last on 2026-12-20". */
export function evidence(w: Pick<Way, 'n' | 'of' | 'lastAt'>, dayOf: (at: number) => string): string {
  const many = w.n === w.of ? (w.n === 1 ? 'once' : `all ${w.n} times`) : `${w.n} of ${times(w.of)}`;
  return `${many}, last on ${dayOf(w.lastAt)}`;
}

/** The question where the acts go two ways, with its answers. The answer is kept word for word as what the owner says. */
export function question(
  key: Key,
  sides: readonly [string, string],
  nameOf: NameOf,
): { prompt: string; options: string[] } | null {
  const plain = (side: string): string | null =>
    sentence({ key, side, n: 0, of: 0, weight: 0, sure: 'likely', lastAt: 0 }, 'you', nameOf);
  const [a, b] = [plain(sides[0]), plain(sides[1])];
  if (a === null || b === null || a === b) return null;
  return {
    prompt: 'What you decided lately goes two ways. Which of these is right?',
    options: [mine(a), mine(b), DEPENDS],
  };
}
/** A risk that they know, out of the words in which it is kept: "It cannot be undone, and I know it: empty the bin". */
export function riskSaid(kept: string): string {
  const [risk = '', about] = kept.split(', and I know it: ');
  if (about === undefined) return kept;
  const what = `${risk.charAt(0).toLowerCase()}${risk.slice(1)}`;
  return `You know the risk of “${about}”, and it is not brought up again: ${what}.`;
}
export const DEPENDS = 'It depends, keep asking me';
/** "You take …" as the owner would say it. */
export const mine = (said: string): string =>
  said
    .replace(/^You\b/, 'I')
    .replace(/\byourself\b/g, 'myself')
    .replace(/\byour\b/g, 'my');

const TIME = /(?<!\d)(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?(?!\d)/i;
/** The minutes of the first time of day that is said, "9 am" or "09:30". */
export function minutesIn(text: string): number | null {
  const [, h = '', m = '0', half] = TIME.exec(text) ?? [];
  if (h === '') return null;
  const hour = (Number(h) % (half === undefined ? 24 : 12)) + (half?.toLowerCase() === 'pm' ? 12 : 0);
  return Number(m) > 59 || Number(h) > 24 ? null : hour * 60 + Number(m);
}

/**
 * On which side of an act the owner's own words are. Null where code cannot tell for certain, and then nothing is asked:
 * only a time, a length and what we wrote on a button ourselves can be told.
 */
export function sideSaid(said: Said, sign: Sign, nameOf: NameOf): string | null {
  const { key } = said;
  const { shape } = kindOf(key);
  if (key.name === 'start' || key.name === 'end') {
    const at = minutesIn(said.text);
    if (at === null || sign.n === undefined) return null;
    const isOut = shape === 'from' ? sign.n < at : sign.n >= at;
    return isOut ? 'no' : 'yes';
  }
  if (key.name === 'length')
    return /(\d+) minutes/.exec(said.text)?.[1] ?? (/one hour/.test(said.text) ? '60' : null);
  const sides = {
    ...{ price: ['low', 'middle', 'high'], speed: ['hour', 'day', 'later'], words: ['shorter', 'longer'] },
  }[key.name as string] ?? ['yes', 'no'];
  const base = { key, n: 0, of: 0, weight: 0, sure: 'likely' as const, lastAt: 0 };
  return (
    sides.find((side) => {
      const text = sentence({ ...base, side }, 'you', nameOf);
      return text !== null && mine(text) === said.text;
    }) ?? null
  );
}
