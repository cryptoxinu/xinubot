import type { AutomationSheet } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { givesStanding } from '../policy/standing-order.ts';
import { actWords } from './acts.ts';
import { type Automation, accountsOf, isScript } from './automation.ts';
import { dollars } from './cost-line.ts';
import { watchWords } from './forms.ts';
import { mindWords } from './minds.ts';
import { findFeeds } from './feeds.ts';
import { findJob } from './registries.ts';

const NOTIFY = {
  push: 'it may notify you of each result',
  inbox: 'results go to the inbox',
  log: 'results stay in its thread',
  brief: 'results come with the morning card',
} as const;
const MISSED = {
  run_once: 'one run makes up for those that were missed',
  skip: 'what was missed is left out',
} as const;
const MODELS = {
  background: 'the model for background work',
  primary: 'the main model of the bot',
} as const;
const indented = (text: string): string =>
  text
    .split('\n')
    .map((l) => `    ${l}`)
    .join('\n');

/** Everything that a signature puts in force, in words and in one order (rule 2). Nothing is shortened. */
export function sheetText(
  s: AutomationSheet,
  a: Automation,
  zone = 'UTC',
  about: { mode?: string; r?: Reader } = {},
): string {
  const lines: string[] = [`${a.name} (${s.ref.bot}/${a.slug})`, '', s.cost.words, ''];
  const say = (name: string, value: string | undefined): void => {
    if (value !== undefined && value !== '') lines.push(`${name}: ${value}`);
  };
  const long = (name: string, value: string | undefined): void => {
    if (value !== undefined) lines.push(`${name}:`, indented(value));
  };
  say('Runs', s.when);
  say('Next', s.next.map((at) => localTime(at, zone)).join('; '));
  long('Does', a.prompt);
  long(`Runs this script (${a.script?.language ?? ''})`, a.script?.source);
  if (a.job !== undefined) {
    const spans = findJob(a.job.runner)?.describe?.(a.job.params, about.r);
    if (spans !== undefined) say('Does', spans.map((x) => ('text' in x ? x.text : x.name)).join(''));
    long(`Job "${a.job.runner}" with`, JSON.stringify(a.job.params, null, 2));
  }
  if (a.task !== undefined) {
    long(`Task "${a.task.name}" with`, JSON.stringify(a.task.inputs, null, 2));
    say('Tells you only when', a.task.watch === undefined ? undefined : watchWords(a.task.watch));
  }
  say('Needs a model each time, because', a.why);
  if (isScript(a.gate)) long(`Only when this check says so (${a.gate.language})`, a.gate.source);
  else if (a.gate !== undefined)
    long(`Only when the check "${a.gate.builtin}" says so, with`, JSON.stringify(a.gate.params));
  if (a.trigger.kind !== 'cron' && a.trigger.kind !== 'once')
    long('Is started by', JSON.stringify(a.trigger, null, 2));
  say('Reads', s.addresses.join(', '));
  say('Accounts', accountsOf(a).join(', '));
  say('Tools', a.prompt === undefined && a.task === undefined ? undefined : a.tools.join(', ') || 'none');
  for (const act of a.acts ?? [])
    say(
      givesStanding() ? 'Each time, without asking you' : 'Each time, once you have said yes',
      actWords(about.r, act),
    );
  say('Mode of its bot', about.mode);
  say('Space', a.delivery.space);
  const { feed } = a.delivery;
  if (feed !== undefined) {
    const name = about.r === undefined ? null : findFeeds()?.nameOf(about.r, s.ref.bot, feed);
    say('Hands its results to', `the system “${name ?? feed.system}” (${feed.system}), under ${feed.feed}`);
  }
  say('Tells you', NOTIFY[a.delivery.notify] + (a.brief === true ? '; this is the morning card' : ''));
  if (a.budget.perDayMicro > 0) {
    say('Budget', `${dollars(a.budget.perRunMicro)} for each run, ${dollars(a.budget.perDayMicro)} a day`);
    say('Model', MODELS[a.model]);
  }
  say('Asks', mindWords(s.models ?? []));
  say('Priority', a.priority);
  say('When it was missed', MISSED[a.missed]);
  if (a.stopAfterResults !== undefined) say('Stops after', `${a.stopAfterResults} results`);
  if (a.expiresAt !== undefined) say('Ends', localTime(a.expiresAt, zone));
  const by = {
    user: 'you',
    bot: 'the bot',
    template: 'a template',
    imported: 'an import',
    system: 'a system',
  };
  say('Made by', by[a.provenance]);
  return `${lines.join('\n')}\n`;
}
const localTime = (at: number, zone: string): string => {
  const z = Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(zone);
  return `${z.toPlainDate().toString()} ${z.toPlainTime().toString({ smallestUnit: 'minute' })} (${zone})`;
};
