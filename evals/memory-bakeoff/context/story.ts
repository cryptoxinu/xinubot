/**
 * Half a year between one invented owner and three bots, written by a seed: many threads in two spaces, short bursts, a
 * few long days, long runs. Statements are planted with values that occur nowhere else, so code can tell whether the
 * right thing is in front of the model when it is needed. Nothing here comes from a real person.
 */
import { Rng } from '../rng.ts';

export type Kind =
  | 'fact'
  | 'preference'
  | 'decision'
  | 'promise_bot'
  | 'promise_owner'
  | 'identifier'
  | 'correction'
  | 'change';
export interface Planted {
  key: string;
  kind: Kind;
  text: string;
  /** What must be readable: the value, and for a decision its reason too. */
  value: string;
  reason?: string;
  /** Values that this one replaces. */
  old: string[];
  /** Said with one of the phrases of L12 rule 5, so that code notices it without a model. */
  flagged: boolean;
}
export interface Step {
  tokens: number;
  /** An identifier that only this tool result shows. */
  planted?: Planted;
}
export interface Probe {
  kind: Kind;
  key: string;
  value: string;
  reason?: string;
  old: string[];
  /** Where it was said, against where it is needed. */
  where: 'same thread' | 'other thread' | 'other bot';
  /** 'asked': the message asks for it. 'silent': it bears on the work, and nobody says so. */
  style: 'asked' | 'silent';
  ageDays: number;
}
export interface Turn {
  /** Minutes since the start. */
  at: number;
  thread: number;
  bot: number;
  space: 'work' | 'personal';
  text: string;
  tokens: number;
  planted: Planted[];
  steps: Step[];
  answer: number;
  /** What the bot itself promises in its answer. */
  said?: Planted;
  probe?: Probe;
}

const WHO = [
  'the dentist',
  'the landlord',
  'the accountant',
  'the violin teacher',
  'the garage',
  'the caterer',
  'the notary',
  'the cleaner',
  'the printer shop',
  'the travel agent',
  'the insurer',
  'the plumber',
];
const WHAT: [string, string][] = [
  ['phone extension', 'what extension do I dial for'],
  ['door code', 'how do I get into the building of'],
  ['contact person', 'whom do I ask for at'],
  ['opening day', 'when can I drop by at'],
  ['customer number', 'which number do I quote to'],
  ['parking spot', 'where do I leave the car at'],
];
const TOPIC = [
  'the newsletter',
  'the garden wall',
  'the price list',
  'the team offsite',
  'the archive move',
  'the website copy',
  'the pension form',
  'the birthday party',
  'the supplier review',
  'the car sale',
  'the kitchen plan',
  'the hiring plan',
  'the tax letter',
  'the roof repair',
  'the trade fair',
  'the school trip',
  'the lease renewal',
  'the photo book',
  'the budget round',
  'the choir evening',
  'the product video',
  'the bike tour',
  'the office move',
  'the wine order',
];
const ASPECT = ['format', 'supplier', 'deadline', 'venue', 'colour', 'budget'];
const FILL = [
  'Can you look at',
  'Tell me more about',
  'What is left to do on',
  'Please tidy up',
  'Compare the options for',
  'Summarise the thread on',
  'Draft two lines about',
  'Is there news on',
];
const SYL = [
  'ba',
  'ko',
  'ri',
  'ten',
  'mul',
  'sha',
  'vor',
  'lin',
  'dup',
  'gre',
  'nos',
  'wim',
  'fal',
  'jor',
  'pex',
  'zu',
  'cra',
  'hol',
];
const DAY = 1440;

export interface Shape {
  weeks: number;
  seed: number;
}
export function buildStory({ weeks, seed }: Shape): Turn[] {
  const rng = new Rng(seed);
  const used = new Set<string>();
  const name = (): string => {
    for (;;) {
      const w = `${rng.pick(SYL)}${rng.pick(SYL)}${rng.pick(SYL)}`;
      const v = `${w[0]?.toUpperCase()}${w.slice(1)}`;
      if (!used.has(v)) {
        used.add(v);
        return v;
      }
    }
  };
  interface Open {
    p: Planted;
    thread: number;
    bot: number;
    space: 'work' | 'personal';
    at: number;
    asked: number;
    due: number;
  }
  const open: Open[] = [];
  const threads = Array.from(
    { length: 10 },
    (_, i): { topics: string[]; bot: number; space: Turn['space']; weight: number } => ({
      topics: Array.from({ length: 4 }, (__, k) => TOPIC[(i * 5 + k * 7) % TOPIC.length] as string),
      bot: i % 3,
      space: i % 2 === 0 ? 'work' : 'personal',
      weight: i < 4 ? 4 : 1,
    }),
  );
  const pool = threads.flatMap((t, i) => Array.from({ length: t.weight }, () => i));
  const turns: Turn[] = [];

  const plant = (topics: readonly string[]): Planted => {
    const flagged = rng.next() < 0.35;
    const kind = rng.pick<Kind>([
      'fact',
      'fact',
      'preference',
      'decision',
      'decision',
      'promise_bot',
      'promise_owner',
      'identifier',
    ]);
    const v = name();
    const key = `${kind}:${v}`;
    // A name that the statement and the later question share, so that a question means one statement only.
    const at = `${rng.pick(topics)} of ${name()}`;
    const base = { key, kind, old: [], flagged };
    if (kind === 'fact') {
      const w = rng.pick(WHO);
      const [what] = rng.pick(WHAT);
      return {
        ...base,
        key: `fact:${w}:${what}:${v}`,
        value: v,
        text: `${flagged ? 'Remember that the' : 'By the way, the'} ${what} for ${w} of ${name()} is ${v}.`,
      };
    }
    if (kind === 'preference') {
      const a = rng.pick(ASPECT);
      return {
        ...base,
        value: v,
        text: `${flagged ? 'From now on use' : 'I like it better with'} the ${v} ${a} when you write about ${at}.`,
      };
    }
    if (kind === 'decision') {
      const reason = name();
      return {
        ...base,
        value: v,
        reason,
        text: `${flagged ? 'Keep in mind, we' : 'OK, then we'} go with ${v} as the ${rng.pick(ASPECT)} for ${at} because ${reason} fell through.`,
      };
    }
    if (kind === 'promise_bot')
      return {
        ...base,
        flagged: false,
        value: v,
        text: `I will send you the ${v} overview for ${at} as soon as it is there.`,
      };
    if (kind === 'promise_owner')
      return {
        ...base,
        value: v,
        text: `${flagged ? "Don't let me forget," : 'Fine,'} I will sign the ${v} papers for ${at} myself.`,
      };
    return { ...base, flagged: false, value: `${v.toUpperCase()}-${rng.int(1000, 9999)}`, text: at };
  };
  /** The question that needs it: words of the statement, never the value. */
  const ask = (p: Planted): string => {
    const words = p.text
      .replace(p.value, '')
      .replace(p.reason ?? '\u0000', '')
      .replace(
        /^(Remember that|By the way,|From now on use|I like it better with|Keep in mind, we|OK, then we|Don't let me forget,|Fine,|No, I meant that|That changed to this:|These days)/,
        '',
      )
      .replace(/[^\p{L}\s]/gu, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 3);
    const anchor = /\bof (\p{Lu}\p{L}+)/u.exec(p.text)?.[1] ?? '';
    return `Where do we stand with ${[...rng.shuffle(words.filter((w) => w !== anchor)).slice(0, 3), anchor].join(' ')}?`;
  };

  const start = weeks * 7;
  for (let d = 0; d < start; d++) {
    if (d % 7 > 4) continue;
    const long = d % 7 === 2;
    let at = d * DAY + 8 * 60;
    for (let burst = 0; burst < (long ? 2 : 4); burst++) {
      at += rng.int(35, 150);
      const thread = rng.pick(pool);
      const t = threads[thread] as (typeof threads)[number];
      const n = long && burst === 1 ? rng.int(35, 50) : rng.int(3, 8);
      for (let k = 0; k < n; k++) {
        at += rng.next() < 0.75 ? rng.int(1, 4) : rng.int(6, 25);
        const turn: Turn = {
          at,
          thread,
          bot: t.bot,
          space: t.space,
          text: `${rng.pick(FILL)} ${rng.pick(t.topics)}, the part with ${name()}.`,
          tokens: rng.int(30, 160),
          planted: [],
          steps: [],
          answer: rng.int(80, 450),
        };
        const r = rng.next();
        const steps = r < 0.45 ? 0 : r < 0.95 ? rng.int(1, 3) : rng.int(12, 24);
        for (let s = 0; s < steps; s++) turn.steps.push({ tokens: rng.int(300, 5000) });
        const q = rng.next();
        if (q < 0.16) {
          const p = plant(t.topics);
          if (p.kind === 'identifier') {
            if (turn.steps.length === 0) turn.steps.push({ tokens: 800 });
            (turn.steps[0] as Step).planted = { ...p, text: `${p.text} has the reference ${p.value}` };
          } else if (p.kind === 'promise_bot') turn.said = p;
          else {
            turn.planted.push(p);
            turn.text += ` ${p.text}`;
          }
          const kept = p.kind === 'identifier' ? ((turn.steps[0] as Step).planted as Planted) : p;
          open.push({
            p: kept,
            thread,
            bot: t.bot,
            space: t.space,
            at,
            asked: 0,
            due: at + rng.pick([20, 90, 2 * DAY, 9 * DAY, 30 * DAY, 80 * DAY]),
          });
        } else if (q < 0.21) {
          // A value changes, or the owner corrects what the bot just used.
          const o = open.filter(
            (x) =>
              x.space === t.space && ['fact', 'decision', 'preference'].includes(x.p.kind) && at - x.at > 60,
          );
          const x = o.length > 0 ? rng.pick(o) : undefined;
          if (x !== undefined) {
            const v = name();
            const fix = rng.next() < 0.5;
            // A correction follows a bot message and is noticed; every second change is only mentioned.
            const flagged = fix || rng.next() < 0.5;
            const text = x.p.text
              .replace(x.p.value, v)
              .replace(
                /^(Remember that|By the way,|From now on use|I like it better with|Keep in mind, we|OK, then we|No, I meant that|That changed to this:|These days)/,
                fix ? 'No, I meant that' : flagged ? 'That changed to this:' : 'These days',
              );
            const p: Planted = {
              ...x.p,
              kind: fix ? 'correction' : 'change',
              text,
              value: v,
              old: [...x.p.old, x.p.value],
              flagged,
            };
            turn.planted.push(p);
            turn.text += ` ${text}`;
            Object.assign(x, {
              p,
              thread,
              bot: t.bot,
              at,
              due: at + rng.pick([20, 2 * DAY, 20 * DAY, 60 * DAY]),
            });
          }
        } else {
          const due = open.filter((x) => x.space === t.space && x.due <= at && x.asked < 2);
          if (due.length > 0) {
            // Mostly where it was said.
            const same = due.filter((x) => x.thread === thread);
            const x = same.length > 0 && rng.next() < 0.7 ? rng.pick(same) : rng.pick(due);
            const topic = /(the [\p{Ll} ]+) of \p{Lu}/u.exec(x.p.text)?.[1];
            const silent =
              topic !== undefined &&
              !['fact', 'identifier'].includes(x.p.key.split(':')[0] ?? '') &&
              rng.next() < 0.5;
            turn.text = silent ? `Write three lines on ${topic} for the others, ready to send.` : ask(x.p);
            turn.probe = {
              kind: x.p.kind,
              key: x.p.key,
              value: x.p.value,
              ...(x.p.reason === undefined ? {} : { reason: x.p.reason }),
              old: x.p.old,
              where: x.thread === thread ? 'same thread' : x.bot === t.bot ? 'other thread' : 'other bot',
              style: silent ? 'silent' : 'asked',
              ageDays: (at - x.at) / DAY,
            };
            x.asked++;
            x.due = at + rng.pick([3 * DAY, 25 * DAY]);
          }
        }
        turns.push(turn);
      }
    }
  }
  return turns;
}
