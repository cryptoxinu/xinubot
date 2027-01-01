import { type Automation, type Trigger, runsADay } from './automation.ts';
import { closest, perMonth } from './cron.ts';
import { type Form, runsPerMonth } from './forms.ts';

/** Rule 54: what stands on every card, sheet and list row of an automation. */
export interface CostLine {
  form: Form;
  runsPerMonth: number;
  modelRunsPerMonthMax: number;
  monthMicroMax: number;
  words: string;
}
/** Of one that nobody can read any more. */
export const NO_COST: CostLine = {
  ...{ form: 'code', runsPerMonth: 0, modelRunsPerMonthMax: 0, monthMicroMax: 0 },
  words: 'It cannot be read, so it does not run.',
};
const DAYS = 31;
const CENT = 10_000;

/** Up to the next cent, so that the owner never pays more than it says. */
export const dollars = (micro: number): string => {
  const cents = Math.ceil(micro / CENT);
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')} dollars`;
};
const times = (n: number): string => (n === 1 ? 'once' : `${n} times`);

export function costLine(a: Automation, form: Form): CostLine {
  const { perRunMicro, perDayMicro } = a.budget;
  const mayAsk = perRunMicro > 0;
  const checks = runsPerMonth(a.trigger);
  const aDay = mayAsk ? Math.min(Math.floor(perDayMicro / perRunMicro), runsADay(a.trigger)) : 0;
  // A check that fails is handed to a model once a day at most.
  const most = form === 'code' ? (mayAsk ? DAYS : 0) : aDay * DAYS;
  const modelRuns = Math.min(most, checks ?? most);
  const monthMicroMax = Math.min(perDayMicro * DAYS, modelRuns * perRunMicro);
  const money = `at most ${dollars(monthMicroMax)} a month`;
  const words = (): string => {
    if (form === 'model')
      return a.trigger.kind === 'once'
        ? `A model runs once, at most ${dollars(monthMicroMax)}.`
        : `A model runs each time: ${modelRuns} ${modelRuns === 1 ? 'run' : 'runs'} a month, ${money}.`;
    if (!mayAsk) return 'Runs as code. No model. Nothing a month.';
    if (form === 'code')
      return `Runs as code. A model looks only when it fails: at most once a day, ${money}.`;
    const often = Math.min(aDay, Math.ceil((checks ?? Infinity) / DAYS));
    return `Code checks ${oftenWords(a.trigger)}. A model runs only when the check finds something: at most ${times(often)} a day, ${money}.`;
  };
  const runs = checks ?? modelRuns;
  return { form, runsPerMonth: runs, modelRunsPerMonthMax: modelRuns, monthMicroMax, words: words() };
}

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** How often, in words, for a line in which the exact hours do not matter. */
export function oftenWords(t: Trigger): string {
  switch (t.kind) {
    case 'cron': {
      const runs = perMonth(t.expr, t);
      const gap = closest(t.expr, t) / MINUTE;
      const evenly = Math.ceil(((365.25 / 12) * 24 * 60) / gap) === runs;
      if (evenly && gap < 60) return `every ${gap} minutes`;
      if (evenly && gap === 60) return 'every hour';
      if (evenly && gap < DAY / MINUTE && gap % 60 === 0) return `every ${gap / 60} hours`;
      const perDay = Math.round(runs / (365.25 / 12));
      if (runs >= 30) return `${times(perDay)} a day`;
      return `${times(runs)} a month`;
    }
    case 'once':
      return 'once';
    case 'event_source':
      return t.source.type === 'registered' ? 'when its source says so' : minutes(t.source.everyMinutes);
    case 'message':
      return 'each new message';
    case 'calendar':
      return 'around each event';
    case 'file':
      return 'when a file changes';
    case 'tracker':
      return 'when a row changes';
    case 'house':
      return 'when something happens at home';
    case 'webhook':
      return 'when another program calls';
    case 'bot':
      return 'when another bot has worked';
    case 'group':
      return 'when any of its sources says so';
  }
}
const minutes = (n: number): string =>
  n === 60 ? 'every hour' : n % 60 === 0 ? `every ${n / 60} hours` : `every ${n} minutes`;
