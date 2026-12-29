import type { HousePart, Json } from '@xinu/proto';
import { type Ability, type Value, favouriteIn, isAct } from '../model.ts';
import { degrees, listed, saying } from '../words.ts';
import type { RuleSpan } from './pills.ts';
import { can, groupIn, isGuarded, partIn } from './reach.ts';
import {
  type Cond,
  EVERYTHING,
  HOUR,
  type HouseRule,
  type HouseWhen,
  MINUTE,
  type Presence,
  type Read,
  type RuleAct,
  type RuleHouse,
  type Sensed,
  type Stands,
  isYes,
} from './types.ts';

// The sentence of a rule, made by code from the rule and from nothing that a model said (R-479, point 4). A name in it can
// come from a device: it stands alone in its own piece, and nothing reads it.

const plural = (n: number, unit: string): string => `${n} ${unit}${n === 1 ? '' : 's'}`;
/** Seconds, as people say them, and none of them left out. */
export function lasting(seconds: number): string {
  const [h, m, s] = [Math.floor(seconds / HOUR), Math.floor((seconds % HOUR) / MINUTE), seconds % MINUTE];
  return listed([
    ...(h > 0 ? [plural(h, 'hour')] : []),
    ...(m > 0 ? [plural(m, 'minute')] : []),
    ...(s > 0 || seconds === 0 ? [plural(s, 'second')] : []),
  ]);
}
const GONE = 'a thing that is gone';
const nameOf = (h: RuleHouse, id: string): string => partIn(h, id)?.name ?? GONE;
const groupName = (h: RuleHouse, id: string): string =>
  id === EVERYTHING ? 'everything' : (groupIn(h, id)?.name ?? GONE);

const ARRIVALS: Readonly<Record<Presence, string>> = {
  i_arrive: 'you arrive',
  i_leave: 'you leave',
  first_arrives: 'the first of us arrives',
  last_leaves: 'the last of us leaves',
};
const SUN = { rise: 'sunrise', set: 'sunset' } as const;
const PRESSED = { single: 'is pressed once', double: 'is pressed twice', long: 'is held down' } as const;
/** What a sensor sees when it turns to that, and what it says while it is so. */
const TURNS: Readonly<Record<string, readonly [turns: string, is: string]>> = {
  'motion:true': ['sees motion', 'sees motion'],
  'motion:false': ['sees no more motion', 'sees no motion'],
  'contact:true': ['closes', 'is closed'],
  'contact:false': ['opens', 'is open'],
  'leak:true': ['finds water', 'finds water'],
  'leak:false': ['finds no more water', 'finds no water'],
  'smoke:true': ['finds smoke', 'finds smoke'],
  'smoke:false': ['finds no more smoke', 'finds no smoke'],
  'gas:true': ['finds gas', 'finds gas'],
  'gas:false': ['finds no more gas', 'finds no gas'],
};
const UNITS: Partial<Record<Read, (n: number) => string>> = {
  ...{ temperature: degrees, humidity: (n) => `${n}% humidity`, light: (n) => `${n} lux` },
  ...{ battery: (n) => `${n}% battery`, watts: (n) => `${n} watts` },
};
const measured = (what: Read, n: number): string => UNITS[what]?.(n) ?? String(n);

function sensedWords(s: Sensed & { margin?: number }, h: RuleHouse, isTurn: boolean): string {
  const name = nameOf(h, s.sensor);
  if (isYes(s.what))
    return `${name} ${TURNS[`${s.what}:${String(s.value ?? true)}`]?.[isTurn ? 0 : 1] ?? ''}`;
  const margin = s.margin === undefined ? '' : `, with a margin of ${measured(s.what, s.margin)}`;
  return `${name} ${isTurn ? 'goes' : 'is'} ${s.op ?? ''} ${measured(s.what, Number(s.value))}${margin}`;
}
/** One number or word of a value. */
const plain = (v: Json | undefined): string => (typeof v === 'object' ? JSON.stringify(v) : String(v));
function standsWords({ state, ability, is }: Stands, h: RuleHouse): string {
  const [name, kind] = [nameOf(h, state), partIn(h, state)?.kind];
  if (ability === 'target') return `${name} is set to ${degrees(Number(is))}`;
  if (ability === 'level') return `${name} is at ${plain(is)}%`;
  if (ability === 'colour' || typeof is === 'object') return `${name} is at ${valueWords(ability, is)}`;
  if (ability === 'white') return `${name} is at ${plain(is)} K`;
  return `${name} is ${kind === 'alarm' || ability !== 'cover' || is === 'open' ? plain(is) : saying(ability, is)}`;
}
export function whenWordsOf(w: HouseWhen, h: RuleHouse): string {
  if ('sun' in w)
    return w.offset === 0
      ? SUN[w.sun]
      : `${lasting(Math.abs(w.offset))} ${w.offset < 0 ? 'before' : 'after'} ${SUN[w.sun]}`;
  if ('presence' in w) return ARRIVALS[w.presence];
  if ('sensor' in w) return sensedWords(w, h, true);
  if ('state' in w)
    return w.for === undefined
      ? standsWords(w, h).replace(/ is (?=on$|off$)/, ' turns ')
      : `${standsWords(w, h)} for ${lasting(w.for)}`;
  if ('scene' in w) return `${groupName(h, w.scene)} is set`;
  return `${nameOf(h, w.button)} ${PRESSED[w.press]}`;
}
export function condWords(c: Cond, h: RuleHouse): string {
  if ('between' in c) return `it is between ${c.between[0]} and ${c.between[1]}`;
  if ('sun' in c) return `the sun is ${c.sun}`;
  if ('home' in c) return `${c.home} is home`;
  return 'sensor' in c ? sensedWords(c, h, false) : standsWords(c, h);
}

/** A value whole, where the word for what was done would leave something of it out. */
function valueWords(ability: Ability, value: Value): string {
  if (ability === 'colour' && typeof value === 'object' && value !== null && !Array.isArray(value))
    return `colour ${plain(value['hue'])}° with ${plain(value['saturation'])}%`;
  if (typeof value === 'object' && value !== null && !Array.isArray(value) && 'volume' in value)
    return `volume ${plain(value['volume'])}%`;
  if (ability === 'level') return `${plain(value)}%`;
  return saying(ability, value);
}

type Choice = { text: string; value: Json };
const FEW = 24;
const levels = (ability: Ability, value: Value): Value[] => {
  if (ability === 'power') return ['on', 'off'];
  if (ability === 'level') return [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
  if (ability === 'target') return [160, 170, 180, 190, 200, 210, 220, 230, 240];
  if (ability === 'cover') return [0, 25, 50, 75, 100];
  if (ability === 'white') return [2200, 2700, 3000, 4000, 5000, 6500];
  if (ability === 'vacuum') return ['cleaning', 'paused', 'docked'];
  if (ability === 'media' && typeof value === 'string') return ['playing', 'paused'];
  if (ability === 'media' && favouriteIn(value) !== undefined) return [value];
  if (ability === 'media') return [10, 20, 30, 40, 50, 60, 70, 80].map((volume) => ({ volume }));
  return [];
};
const withChoices = (text: string, field: string, value: Json, choices: readonly Choice[]): RuleSpan => ({
  ...{ text, field, value },
  // One choice is none.
  ...(choices.length < 2 ? {} : { choices: choices.slice(0, FEW) }),
});

function targetPill(a: RuleAct, field: string, h: RuleHouse): RuleSpan {
  const { ability, value } = a;
  const isOpen = (p: HousePart): boolean =>
    ability !== undefined && value !== undefined && can(p, ability, value) && !isGuarded(p, ability, value);
  const parts = h.parts
    .filter((p) => isOpen(p) && p.untried !== true)
    .map((p) => ({ text: p.name, value: { part: p.id, group: null } }));
  const text = a.part === undefined ? groupName(h, a.group ?? '') : nameOf(h, a.part);
  const own = a.part === undefined ? { group: a.group ?? '' } : { part: a.part };
  return withChoices(text, field, own, [
    { text: 'everything', value: { group: EVERYTHING, part: null } },
    ...parts,
  ]);
}
function valuePill(a: RuleAct, field: string, h: RuleHouse): RuleSpan {
  const { ability = 'power', value = null } = a;
  const part = a.part === undefined ? undefined : partIn(h, a.part);
  const choices = levels(ability, value)
    .filter(
      (v) => isAct(ability, v, part?.limits ?? {}) && (part === undefined || !isGuarded(part, ability, v)),
    )
    .map((v) => ({ text: valueWords(ability, v), value: { ability, value: v } }));
  return withChoices(valueWords(ability, value), field, { ability, value }, choices);
}
/** "turn on Hall light", "set Hall light to 30%", "lock Front door", "set Evening". */
function actSpans(a: RuleAct, field: string, h: RuleHouse): RuleSpan[] {
  if (a.scene !== undefined) {
    const scenes = h.groups.filter((g) => g.kind === 'scene');
    const choices = scenes.map((g) => ({ text: g.name, value: { scene: g.id } }));
    return [{ text: 'set ' }, withChoices(groupName(h, a.scene), field, { scene: a.scene }, choices)];
  }
  const [target, value] = [targetPill(a, field, h), valuePill(a, field, h)];
  if (a.ability === 'power') return [{ text: 'turn ' }, value, { text: ' ' }, target];
  if (a.ability === 'lock' && a.value === 'locked')
    return [{ ...value, text: 'lock' }, { text: ' ' }, target];
  return [{ text: 'set ' }, target, { text: ' to ' }, value];
}
const joined = (all: readonly RuleSpan[][]): RuleSpan[] =>
  all.flatMap((one, i) => (i === 0 ? one : [{ text: i === all.length - 1 ? ' and ' : ', ' }, ...one]));
const actsSpans = (acts: readonly RuleAct[], field: string, h: RuleHouse): RuleSpan[] =>
  joined(acts.map((a, i) => actSpans(a, `${field}.${i}`, h)));

function whenChoices(w: HouseWhen, h: RuleHouse): Choice[] {
  const all: HouseWhen[] =
    'sun' in w
      ? [-HOUR, -30 * MINUTE, 0, 30 * MINUTE, HOUR].flatMap((offset) =>
          (['rise', 'set'] as const).map((sun) => ({ sun, offset })),
        )
      : 'presence' in w
        ? (Object.keys(ARRIVALS) as Presence[]).map((presence) => ({ presence }))
        : 'button' in w
          ? (['single', 'double', 'long'] as const).map((press) => ({ button: w.button, press }))
          : 'state' in w && w.for !== undefined
            ? [5, 10, 15, 30, 60].map((n) => ({ ...w, for: n * MINUTE }))
            : [];
  return all.map((x) => ({ text: whenWordsOf(x, h), value: x as unknown as Json }));
}

/** `starts`: when the clock, a calendar or another bot starts it, in the words that L19 has for its trigger. */
export function sentence(rule: HouseRule, h: RuleHouse, starts?: string): RuleSpan[] {
  const { when, onlyIf = [], except = [], then } = rule;
  const spans: RuleSpan[] = [];
  if (when === null) {
    const words = starts ?? 'when it is started';
    spans.push({ text: `${words[0]?.toUpperCase() ?? ''}${words.slice(1)}`, field: 'when', value: null });
  } else {
    const isTime = 'sun' in when && when.offset === 0;
    if (!('sun' in when)) spans.push({ text: 'When ' });
    else if (isTime) spans.push({ text: 'At ' });
    const text = whenWordsOf(when, h);
    const field = when as unknown as Json;
    spans.push(withChoices(text, 'when', field, whenChoices(when, h)));
  }
  onlyIf.forEach((c, i) => {
    spans.push({ text: i === 0 ? ', but only if ' : ' and ' });
    spans.push({ text: condWords(c, h), field: `onlyIf.${i}`, value: c as unknown as Json });
  });
  spans.push({ text: ', ' }, ...actsSpans(rule.do, 'do', h));
  if (except.length > 0) {
    const text = listed(except.map((id) => nameOf(h, id)));
    spans.push({ text: ' except ' }, { text, field: 'except', value: [...except] });
  }
  spans.push({ text: '.' });
  if (then !== undefined) spans.push(...thenSpans(then, h));
  if (rule.window !== undefined)
    spans.push(
      { text: ' If I am more than ' },
      { text: lasting(rule.window), field: 'window', value: rule.window },
      { text: ' late, I leave it.' },
    );
  return spans;
}
function thenSpans(then: NonNullable<HouseRule['then']>, h: RuleHouse): RuleSpan[] {
  const { after, at } = then;
  const words = (x: { after?: number; at?: string }): string =>
    x.after === undefined ? `At ${x.at ?? ''}` : `${lasting(x.after)} later`;
  const times = [1, 5, 10, 15, 30, 60].map((n) => ({ after: n * MINUTE, at: null }));
  const choices = [
    ...times.map((v) => ({ text: words({ after: v.after }), value: v })),
    ...(h.place === null
      ? []
      : ['sunrise', 'sunset'].map((s) => ({ text: words({ at: s }), value: { at: s, after: null } }))),
  ];
  const own = after === undefined ? { at: at ?? '' } : { after };
  return [
    { text: ' ' },
    withChoices(
      words({ ...(after === undefined ? {} : { after }), ...(at === undefined ? {} : { at }) }),
      'then',
      own,
      choices,
    ),
    ...[{ text: ', ' }, ...actsSpans(then.do, 'then.do', h), { text: '.' }],
  ];
}
