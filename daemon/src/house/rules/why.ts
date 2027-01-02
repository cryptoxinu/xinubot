import { type Audience, audienceOfThreads } from '../../engine/automation-visibility.ts';
import { ownerZone } from '../../engine/zone.ts';
import type { Reader } from '../../engine/rows.ts';
import type { FirstMessage, HandlerAnswer, HandlerContext } from '../../runtime/turn-handlers.ts';
import { languageOf } from '../commands.ts';
import { chosen, housesIn, readIn } from '../far/which.ts';
import { wordsOf } from '../grammar.ts';
import type { House } from '../house.ts';
import { type Ability, type Value, stateOf } from '../model.ts';
import { Names } from '../names.ts';
import { type PartRow, readPart } from '../rows.ts';
import type { HouseTalk } from '../talk.ts';
import { thing } from '../words.ts';
import type { RanBy } from './maker.ts';
import { placeOf } from './place.ts';
import { quoted, timeAt } from './runner.ts';

// "Why did the hall light go on?" is answered from the log by code, with no model (R-483).

export type State = 'on' | 'off' | 'open' | 'closed' | 'locked' | 'unlocked';
export const STATES: Readonly<Record<string, State>> = {
  ...{
    on: 'on',
    off: 'off',
    open: 'open',
    opened: 'open',
    closed: 'closed',
    close: 'closed',
    shut: 'closed',
  },
  ...{ locked: 'locked', lock: 'locked', unlocked: 'unlocked', unlock: 'unlocked' },
};
/** What stands between a thing and "on". */
export const MOVES = new Set([
  ...[
    'go',
    'goes',
    'going',
    'went',
    'come',
    'comes',
    'came',
    'turn',
    'turns',
    'turned',
    'switch',
    'switched',
  ],
  ...[
    'get',
    'got',
    'gotten',
    'gone',
    'been',
    'be',
    'still',
    'just',
    'itself',
    'suddenly',
    'put',
    'left',
    'now',
  ],
]);
export const DID = new Set(['did', 'is', 'was', 'has', 'does', 'are', 'were']);
const PUT = new Set(['turned', 'switched', 'put']);
/** When it was, in his words, longest first. */
const TIMES = [
  'earlier today',
  'last night',
  'this morning',
  'this evening',
  'yesterday',
  'tonight',
  'today',
];
const LAST = new Set(['again', 'now', 'then', 'please', 'earlier', 'just', '?', '!']);

export interface Question {
  thing: string[];
  state: State;
  when: string | null;
}
/** The words of a question without what only ends it, and the time in it. */
export function heardIn(text: string): { words: string[]; when: string | null } {
  let words = wordsOf(text);
  const trim = (): void => {
    while (LAST.has(words.at(-1) ?? '')) words = words.slice(0, -1);
  };
  trim();
  const said = words.join(' ');
  const time = TIMES.find((x) => said.endsWith(` ${x}`));
  if (time === undefined) return { words, when: null };
  words = words.slice(0, -time.split(' ').length);
  trim();
  return { words, when: time };
}
/** Null: it is no such question, and somebody else reads it. */
export function questionIn(text: string): Question | null {
  const { words, when } = heardIn(text);
  const [first = '', second = '', third = ''] = words;
  if (first === 'who' || first === 'what') {
    // "Who turned off the hall light", "who turned the hall light off", "who locked the front door".
    if (PUT.has(second)) {
      if (third === 'on' || third === 'off') return asked(words.slice(3), third, when);
      const last = words.at(-1);
      return last === 'on' || last === 'off' ? asked(words.slice(2, -1), last, when) : null;
    }
    const state = second.endsWith('ed') || second === 'shut' ? STATES[second] : undefined;
    return state === undefined ? null : asked(words.slice(2), state, when);
  }
  if (first !== 'why' || !DID.has(second)) return null;
  const state = STATES[words.at(-1) ?? ''];
  let end = words.length - 1;
  while (MOVES.has(words[end - 1] ?? '')) end -= 1;
  return state === undefined ? null : asked(words.slice(2, end), state, when);
}
const asked = (of: string[], state: State, when: string | null): Question | null =>
  of.length === 0 ? null : { thing: of, state, when };

/** What of a part is in that state, and whether a value is it. Null: this thing knows no such state. */
export function lookFor(p: PartRow, state: State): { ability: Ability; is: (v: Value) => boolean } | null {
  const field = (v: Value, name: string): unknown =>
    typeof v === 'object' && v !== null && !Array.isArray(v) ? v[name] : undefined;
  if (state === 'on' || state === 'off')
    return p.abilities.includes('power') ? { ability: 'power', is: (v) => v === state } : null;
  if (state === 'locked')
    return p.abilities.includes('lock') ? { ability: 'lock', is: (v) => v === 'locked' } : null;
  if (state === 'unlocked')
    return p.abilities.includes('lock') ? { ability: 'lock', is: (v) => v === 'unlocked' } : null;
  const isOpen = state === 'open';
  if (p.abilities.includes('cover'))
    return {
      ability: 'cover',
      is: (v) => typeof field(v, 'position') === 'number' && Number(field(v, 'position')) > 0 === isOpen,
    };
  return p.abilities.includes('sensor')
    ? { ability: 'sensor', is: (v) => field(v, 'contact') === !isOpen }
    : null;
}

const HOUR = 3_600_000;
/** From when to when he means, on the clock of the house. */
export function span(when: string | null, now: number, zone: string): [number, number] {
  if (when === null) return [0, now];
  const today = Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(zone).startOfDay();
  const start = today.epochMilliseconds;
  const before = today.subtract({ days: 1 }).epochMilliseconds;
  if (when === 'yesterday') return [before, start];
  // The night that is over, or the one that has just begun to be over.
  if (when === 'last night') return [start - 6 * HOUR, Math.min(now, start + 8 * HOUR)];
  if (when === 'this morning') return [start, Math.min(now, start + 12 * HOUR)];
  if (when === 'this evening' || when === 'tonight') return [start + 16 * HOUR, now];
  return [start, now];
}

const WENT: Readonly<Record<State, string>> = {
  ...{ on: 'went on', off: 'went off', open: 'opened', closed: 'closed' },
  ...{ locked: 'was locked', unlocked: 'was unlocked' },
};
export const ASKED: Readonly<Record<State, string>> = {
  ...{ on: 'turn on', off: 'turn off', open: 'open', closed: 'close', locked: 'lock', unlocked: 'unlock' },
};
const parsed = (v: unknown): Value => (typeof v === 'string' ? (JSON.parse(v) as Value) : null);
const MOST_ROWS = 500;

export interface WhyParts {
  house: House;
  talk: () => HouseTalk;
  now: () => number;
  ranBy: (r: Reader, occurrence: string, there: Audience) => RanBy | null;
}
export function whyHandler(p: WhyParts) {
  return (m: FirstMessage, ctx: HandlerContext): HandlerAnswer => {
    const q = questionIn(m.words);
    if (q === null) return 'pass';
    const found = ctx.read((r) => {
      const { readings } = readIn(q.thing.join(' '), housesIn(p.house.view(r)), (said, { view }) => {
        const meant = new Names(view, languageOf('en')).resolve(wordsOf(said));
        return meant === null || 'ask' in meant ? null : meant.parts;
      });
      const device = String(
        r.prepare('SELECT device_id FROM messages WHERE id = ?').get([m.id])?.['device_id'],
      );
      const parts = chosen(r, readings, { device, last: p.talk().last.in(m.threadId) })?.means ?? [];
      const part = parts.length === 1 ? readPart(r, parts[0] ?? '') : null;
      const look = part === null ? null : lookFor(part, q.state);
      if (part === null || look === null) return null;
      const there = audienceOfThreads(r, [m.threadId]);
      return { part: part.id, line: lineOf(r, p, { part, look, q, there }) };
    });
    if (found === null) return 'pass';
    const at = { threadId: m.threadId, runId: m.runId };
    return { handled: (t) => void p.talk().says(t, at, found.line, [found.part]) };
  };
}

function lineOf(
  r: Reader,
  p: WhyParts,
  {
    part,
    look,
    q,
    there,
  }: {
    part: PartRow;
    look: { ability: Ability; is: (v: Value) => boolean };
    q: Question;
    there: Audience;
  },
): string {
  const zone = placeOf(r)?.tz ?? ownerZone(r);
  const now = p.now();
  const [from, to] = span(q.when, now, zone);
  const rows = r
    .prepare(
      `SELECT at, value_from, value_to, cause, result FROM house_log
       WHERE part_id = ? AND ability = ? AND at BETWEEN ? AND ? AND result IN ('told', 'confirmed', 'sent')
       ORDER BY at DESC, id DESC LIMIT ?`,
    )
    .all([part.id, look.ability, from, to, MOST_ROWS]);
  // The row that made it so, and none that found it so already. The first word that a thing ever says is no change.
  const isFirst = (x: (typeof rows)[number]): boolean => x['value_from'] === null && x['result'] === 'told';
  const makesIt = rows.filter((x) => !isFirst(x) && look.is(parsed(x['value_to'])));
  const turn = makesIt.find((x) => !look.is(parsed(x['value_from'])));
  const row = turn ?? makesIt.find((x) => x['result'] === 'sent');
  const name = thing(part.name, part.kind);
  if (row === undefined)
    return `I have no record that ${name.replace(/^The /, 'the ')} ${WENT[q.state]}${q.when === null ? '. I keep one for 30 days' : ` ${q.when}`}.`;
  const at = Number(row['at']);
  const when = `${dayOf(at, now, zone)}at ${timeAt(at, zone)} ${causeOf(r, p, String(row['cause']), there)}`;
  // Of an act that is under way the house shows already what it is about to be, but never of what makes a home safe.
  const isSo = row['result'] !== 'sent' || look.is(stateOf(part.state, look.ability)?.value ?? null);
  return row === turn && isSo
    ? `${name} ${WENT[q.state]} ${when}.`
    : `${name} was asked to ${ASKED[q.state]} ${when}, and has not said yet that it did.`;
}
function dayOf(at: number, now: number, zone: string): string {
  const [a, b] = [at, now].map((x) =>
    Temporal.Instant.fromEpochMilliseconds(x).toZonedDateTimeISO(zone).toPlainDate(),
  );
  if (a === undefined || b === undefined || a.equals(b)) return '';
  if (a.equals(b.subtract({ days: 1 }))) return 'yesterday ';
  return `on ${a.toLocaleString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })} `;
}
/** Who did it. A name in it is somebody's text: it stands in quotation marks and nothing reads it. */
function causeOf(r: Reader, p: WhyParts, cause: string, there: Audience): string {
  const at = cause.indexOf(':');
  const [who, id] = at < 0 ? [cause, ''] : [cause.slice(0, at), cause.slice(at + 1)];
  if (who === 'you') {
    const name = r.prepare('SELECT name FROM devices WHERE id = ?').get([id])?.['name'];
    return `because you asked for it${typeof name === 'string' && name !== '' ? `, on ${quoted(name)}` : ' in Xinu Bot'}`;
  }
  if (who === 'bot') {
    const bot = r.prepare('SELECT bot FROM runs WHERE id = ?').get([id])?.['bot'];
    return `because ${typeof bot === 'string' ? `the bot ${quoted(bot)}` : 'a bot'} did it`;
  }
  if (who === 'rule') {
    const by = p.ranBy(r, id, there);
    if (by === 'hidden') return 'because another rule ran';
    return by === null
      ? 'because a rule ran that is not there any more'
      : `because ${quoted(by.name)} ran ${by.how}`;
  }
  return who === 'switch' ? 'because of its switch or another app' : 'because of its maker, or by itself';
}
