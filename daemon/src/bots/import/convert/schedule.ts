import type { Json, JsonObject } from '@xinu/proto';
import { XinuError } from '../../../errors.ts';
import { NotPlain, plainDocument } from '../../../plain-yaml.ts';
import {
  type Automation,
  type TimeTrigger,
  automationText,
  readAutomation,
} from '../../../scheduler/automation.ts';
import { parseCron } from '../../../scheduler/cron.ts';
import type { SkipReason } from '../types.ts';
import { slugOf } from './identity.ts';

/** One job of an old schedule, as far as its words say what it is. */
export interface OldJob {
  part: string;
  name: string;
  prompt: string;
  /** What says when, as it stands there. */
  when: Json;
  zone?: string;
  /** Whose job it was, by the name of that time. */
  bot?: string;
  expiresAt?: number;
  notes: string[];
  /** It starts a program, and says to nobody what it wants. */
  isProgram: boolean;
}
export interface Fault {
  reason: SkipReason;
  why: string;
}

const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
const textIn = (o: JsonObject, ...keys: string[]): string => {
  for (const k of keys) if (typeof o[k] === 'string' && o[k].trim() !== '') return o[k].trim();
  return '';
};
/** So many jobs of one file are looked at. */
export const MOST_JOBS = 500;

/** The jobs of a file. Throws `SyntaxError` or `NotPlain` for one that cannot be read. */
export function jobsIn(within: string, text: string): OldJob[] {
  if (within.endsWith('crontab')) return inCrontab(text);
  const all: unknown = /\.ya?ml$/.test(within) ? plainDocument(text).doc.toJS() : JSON.parse(text);
  const list = Array.isArray(all) ? all : listIn(all);
  return list.map((j, n) => jobOf(isObject(j) ? j : {}, n));
}
function listIn(all: unknown): unknown[] {
  if (!isObject(all)) return [];
  for (const key of ['jobs', 'schedules', 'automations', 'tasks', 'crons']) {
    const v = all[key];
    if (Array.isArray(v)) return v;
    if (isObject(v)) return Object.entries(v).map(([name, j]) => (isObject(j) ? { name, ...j } : j));
  }
  return [all];
}
const inCrontab = (text: string): OldJob[] =>
  text.split('\n').flatMap((line, n) =>
    /^\s*(?:#|$|\w+\s*=)/.test(line)
      ? []
      : [
          {
            ...{ part: `line ${n + 1}`, name: '', prompt: '', when: null, notes: [], isProgram: true },
          },
        ],
  );

function jobOf(j: JsonObject, n: number): OldJob {
  const payload = isObject(j['payload']) ? j['payload'] : {};
  const prompt =
    textIn(j, 'prompt', 'message', 'instructions', 'task', 'text') ||
    textIn(payload, 'message', 'text', 'prompt');
  const schedule = j['schedule'] ?? j['trigger'] ?? j['cron'] ?? j['every'] ?? j['when'] ?? null;
  const of = isObject(schedule) ? schedule : {};
  const zone = textIn(of, 'tz', 'timezone') || textIn(j, 'tz', 'timezone', 'time_zone');
  const delivery = isObject(j['delivery']) ? j['delivery'] : {};
  const to = [
    textIn(j, 'deliver', 'channel', 'target'),
    textIn(delivery, 'channel', 'mode'),
    textIn(delivery, 'to'),
  ];
  const model = textIn(j, 'model') || textIn(payload, 'model');
  const ends = momentOf(j['expiresAt'] ?? j['expires_at'] ?? null, 'UTC');
  const bot = textIn(j, 'agentId', 'agent', 'bot', 'profile');
  const name = textIn(j, 'name', 'title', 'description', 'slug') || textIn(j, 'id');
  const target = to.filter((x) => x !== '').join(' ');
  return {
    ...{ part: `job ${n + 1}`, name, prompt, when: schedule },
    ...(zone === '' ? {} : { zone }),
    ...(bot === '' ? {} : { bot }),
    ...(ends === null ? {} : { expiresAt: ends }),
    notes: [
      ...(target === '' ? [] : [`it told its result to ${target}; here it stands in the chat of the bot`]),
      ...(model === '' ? [] : [`it used the model ${model}, which is not taken over`]),
    ],
    isProgram:
      prompt === '' &&
      [j, payload].some((x) => ['script', 'command', 'argv', 'code'].some((k) => (x[k] ?? null) !== null)),
  };
}

const MINUTE = 60_000;
/** A moment that names its zone, or one on the clock of `zone`. */
function momentOf(v: unknown, zone: string): number | null {
  if (typeof v === 'number') return Number.isSafeInteger(v) && v > 0 ? (v < 1e11 ? v * 1000 : v) : null;
  if (typeof v !== 'string') return null;
  try {
    return Temporal.Instant.from(v).epochMilliseconds;
  } catch {
    // It names no zone of its own.
  }
  try {
    return Temporal.PlainDateTime.from(v).toZonedDateTime(zone).epochMilliseconds;
  } catch {
    return null;
  }
}
const UNITS: Readonly<Record<string, number>> = { m: 1, h: 60, d: 1440 };
const EVERY = /^(?:every\s+)?(?:(\d+)\s*)?(m|min(?:ute)?s?|h|hrs?|hours?|d|days?)$/i;
/** "every 15 minutes" as the times of a clock. Null when the clock has no such times. */
function everyMinutes(minutes: number): string | null {
  if (!Number.isInteger(minutes) || minutes < 1) return null;
  if (minutes < 60) return 60 % minutes === 0 ? (minutes === 1 ? '* * * * *' : `*/${minutes} * * * *`) : null;
  if (minutes % 60 !== 0) return null;
  const hours = minutes / 60;
  if (hours < 24) return 24 % hours === 0 ? (hours === 1 ? '0 * * * *' : `0 */${hours} * * *`) : null;
  return hours === 24 ? '0 0 * * *' : null;
}
const unsupported = (why: string): Fault => ({ reason: 'unsupported_schedule', why });

/** When it ran, as a trigger of this program. What has no equal here is not taken over in another form. */
export function triggerOf(
  { when, zone }: Pick<OldJob, 'when' | 'zone'>,
  o: { zone: string; ownerZone: string; now: number },
): { trigger: TimeTrigger; notes: string[] } | Fault {
  const tz = zone ?? o.zone;
  const notes = zone === undefined ? ['zone assumed: the clock where you are'] : [];
  const s: JsonObject = isObject(when) ? when : {};
  const cron = (expr: string, more: string[] = []): { trigger: TimeTrigger; notes: string[] } | Fault => {
    const fields = expr.trim().split(/\s+/);
    if (fields.length !== 5) return unsupported('it has not the five fields of minutes to days of the week');
    try {
      parseCron(fields.join(' '));
      if (tz !== 'owner') Temporal.Now.zonedDateTimeISO(tz);
    } catch {
      return unsupported('its time or its zone cannot be read');
    }
    return { trigger: { kind: 'cron', expr: fields.join(' '), tz }, notes: [...notes, ...more] };
  };
  const every = (minutes: number): ReturnType<typeof cron> => {
    const expr = everyMinutes(minutes);
    return expr === null
      ? unsupported('its steps do not fit into an hour or a day')
      : cron(expr, ['it ran in equal steps; here it runs at the times of the clock']);
  };
  const once = (v: unknown): ReturnType<typeof cron> => {
    const at = momentOf(v, tz === 'owner' ? o.ownerZone : tz);
    if (at === null) return unsupported('its time cannot be read');
    if (at <= o.now) return { reason: 'invalid', why: 'its time is over' };
    const saysZone = typeof v === 'number' || /(?:Z|[+-]\d\d(?::?\d\d)?)$/i.test(String(v).slice(10));
    return { trigger: { kind: 'once', at }, notes: saysZone ? [] : notes };
  };
  const said = typeof when === 'string' ? when.trim() : textIn(s, 'expr', 'cron', 'expression');
  if (s['kind'] === 'every' || typeof s['everyMs'] === 'number') return every(Number(s['everyMs']) / MINUTE);
  if (s['kind'] === 'interval' || typeof s['minutes'] === 'number') return every(Number(s['minutes']));
  if (s['kind'] === 'at' || s['kind'] === 'once')
    return once(s['at'] ?? s['atMs'] ?? s['run_at'] ?? s['runAt'] ?? null);
  if (said === '') return unsupported('it says no time that this program knows');
  const step = EVERY.exec(said);
  if (step !== null)
    return every(Number(step[1] ?? 1) * (UNITS[(step[2] ?? 'm')[0]?.toLowerCase() ?? 'm'] ?? 1));
  if (/^\d{4}-\d{2}-\d{2}/.test(said)) return once(said);
  return cron(said);
}

const LONGEST = 8000;
/** What an old schedule may cost, until the owner says something else on the sheet that switches it on. */
const BUDGET = { perRunMicro: 100_000, perDayMicro: 500_000 } as const;
const WHY = 'Your earlier assistant asked a model each time as well.';

/** The job as an automation that is off, for this space, with no tool and no account. */
export function automationOf(
  job: OldJob,
  o: { space: string; zone: string; ownerZone: string; now: number; taken: ReadonlySet<string> },
): { slug: string; text: string; notes: string[] } | Fault {
  if (job.isProgram)
    return { reason: 'not_converted', why: 'it starts a program, and an import starts none' };
  if (job.prompt === '') return { reason: 'invalid', why: 'it does not say what is to be done' };
  if ([...job.prompt].length > LONGEST) return { reason: 'too_large', why: 'its text is too long' };
  const when = triggerOf(job, o);
  if ('reason' in when) return when;
  if (job.expiresAt !== undefined && job.expiresAt <= o.now)
    return { reason: 'invalid', why: 'it has run out' };
  const first = slugOf(job.name).slice(0, 40) || job.part.replace(' ', '-');
  let slug = first;
  for (let n = 2; o.taken.has(slug); n++) slug = `${first}-${n}`;
  const a: Automation = {
    ...{
      name: [...(job.name || 'From your earlier assistant')].slice(0, 80).join(''),
      slug,
      prompt: job.prompt,
    },
    ...{ why: WHY, trigger: when.trigger, delivery: { space: o.space, notify: 'inbox' }, tools: [] },
    ...{ budget: { ...BUDGET }, model: 'background', missed: 'run_once', priority: 'low' },
    ...(job.expiresAt === undefined ? {} : { expiresAt: job.expiresAt }),
    provenance: 'imported',
  };
  try {
    return { slug, text: automationText(readAutomation(a)), notes: [...when.notes, ...job.notes] };
  } catch (e) {
    if (e instanceof XinuError) return { reason: 'invalid', why: e.message };
    throw e;
  }
}

/** An automation of an exported folder of this program, without what says that it may run. */
export const isOwnFile = (within: string): boolean => within.endsWith('/automation.json');
export const cannotBeRead = (e: unknown): boolean => e instanceof SyntaxError || e instanceof NotPlain;
