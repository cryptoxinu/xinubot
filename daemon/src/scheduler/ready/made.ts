import type { JsonObject } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import type { Automation, Builtin, Notify, Trigger } from '../automation.ts';
import { wallAt } from '../cron.ts';
import type { WhenAsked } from '../when.ts';

/** What the owner has filled in, checked, and where it is to run. */
export interface Filled {
  /** `HH:MM`, `YYYY-MM-DD`, or the value of a choice. */
  at: string;
  /** Of a week, from Sunday, 0. */
  day: number;
  about: string;
  slug: string;
  space: string;
  zone: string;
  now: number;
  /** Those of these tools that there are and that this bot may use. */
  usable(tools: readonly string[]): string[];
}
/** An automation, or reminders, which code alone brings and which the owner finds among their reminders. */
export type Made =
  { automation: Automation; addresses?: string[] } | { reminders: { text: string; when: WhenAsked }[] };

/** What one run may cost and what a day may, in millionths of a dollar: that of the bots we ship. */
const BUDGET = { perRunMicro: 100_000, perDayMicro: 300_000 };
const MORNING = '09:00';

const common = (f: Filled, name: string) =>
  ({ name, slug: f.slug, model: 'background', priority: 'normal', provenance: 'template' }) as const;

interface Work {
  name: string;
  trigger: Trigger;
  prompt: string;
  tools: readonly string[];
  /** Why a model is needed each time. Work that begins when code has seen a change needs no reason. */
  why?: string;
  notify?: Notify;
  /** Code that looks first. With nothing new no model is asked. */
  gate?: Builtin;
  brief?: true;
  /** The last day on which it looks. */
  until?: string;
}
/** Work for a model: at its time, or when code has seen a change. */
export function work(f: Filled, w: Work): Made {
  const { name, trigger, prompt, why, gate, brief, until } = w;
  const automation: Automation = {
    ...common(f, name),
    ...{ prompt, trigger, budget: BUDGET, tools: f.usable(w.tools), missed: 'run_once' },
    delivery: { space: f.space, notify: w.notify ?? 'inbox' },
    ...(why === undefined ? {} : { why }),
    ...(gate === undefined ? {} : { gate }),
    ...(brief === undefined ? {} : { brief }),
    ...(until === undefined ? {} : { expiresAt: dayAfter(until, f.zone) }),
  };
  const isPage = trigger.kind === 'event_source' && trigger.source.type === 'web';
  return isPage ? { automation, addresses: [f.about] } : { automation };
}

/** Work that code does, without a model and without a question. */
export function code(
  f: Filled,
  c: { name: string; runner: string; params: JsonObject; trigger: Trigger },
): Made {
  const { name, runner, params, trigger } = c;
  return {
    automation: {
      ...common(f, name),
      ...{ job: { runner, params }, trigger, tools: [], budget: { perRunMicro: 0, perDayMicro: 0 } },
      ...{ delivery: { space: f.space, notify: 'push' }, missed: 'skip' },
    },
  };
}

// -- When

/** `07:30` as the first two fields of a cron expression. */
const clockOf = (at: string): string => `${Number(at.slice(3))} ${Number(at.slice(0, 2))}`;
const cron = (at: string, rest: string): Trigger => ({
  ...{ kind: 'cron', expr: `${clockOf(at)} ${rest}`, tz: 'owner' },
});
/** At this time on these days of the week; every day without them. */
export const each = (at: string, weekdays = '*'): Trigger => cron(at, `* * ${weekdays}`);
export const monthly = (at: string): Trigger => cron(at, '1 * *');
export const page = (url: string, everyMinutes: number): Trigger => ({
  ...{ kind: 'event_source', source: { type: 'web', url, everyMinutes }, extract: { type: 'text' } },
  ...{ state: 'changed', cooldown: 0 },
});

const dayAfter = (date: string, zone: string): number =>
  Temporal.PlainDate.from(date).add({ days: 1 }).toZonedDateTime(zone).epochMilliseconds;
/** A day in words, such as `14 March 2027`. */
export const day = (date: string): string => `${dayInYear(date)} ${date.slice(0, 4)}`;
const dayInYear = (date: string): string =>
  new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(
    Date.parse(`${date}T00:00Z`),
  );

/** In the morning, so many days before: the first of them that is still to come. */
export function daysBefore(f: Pick<Filled, 'at' | 'zone' | 'now'>, before: readonly number[]): WhenAsked {
  const date = Temporal.PlainDate.from(f.at);
  const times = before.map((days) => `${date.subtract({ days }).toString()}T${MORNING}`);
  const at = times.find((wall) => wallAt(wall, f.zone) > f.now);
  if (at === undefined) throw new XinuError('invalid_argument', 'that day is over', { field: 'at' });
  return { at };
}

/** Every year, so many days before, and once more this year when that morning is over and the day is not. */
export function birthdays(f: Filled, before: number): { text: string; when: WhenAsked }[] {
  const today = Temporal.Instant.fromEpochMilliseconds(f.now).toZonedDateTimeISO(f.zone).toPlainDate();
  const born = Temporal.PlainDate.from(f.at).toPlainMonthDay();
  const text = `Birthday on ${dayInYear(f.at)}: ${f.about}.`;
  // A leap year, so that the day before the first of March is there. The text names the day itself.
  const told = born.toPlainDate({ year: 2028 }).subtract({ days: before });
  // March 7 needs the last day of February even when there is no 29th.
  const on = told.month === 2 && told.day === 29 ? '29L' : String(told.day);
  const yearly = { every: `${clockOf(MORNING)} ${on} ${told.month} *` };
  const inYear = born.toPlainDate({ year: today.year });
  const next =
    Temporal.PlainDate.compare(inYear, today) < 0 ? born.toPlainDate({ year: today.year + 1 }) : inYear;
  const isMissed = wallAt(`${next.subtract({ days: before }).toString()}T${MORNING}`, f.zone) <= f.now;
  const isStillToCome = wallAt(`${next.toString()}T${MORNING}`, f.zone) > f.now;
  const soon = isMissed && isStillToCome ? [daysBefore({ ...f, at: next.toString() }, [3, 1, 0])] : [];
  return [yearly, ...soon].map((when) => ({ text, when }));
}
