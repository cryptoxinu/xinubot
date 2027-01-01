import type { Day } from '../../memory/dates.ts';
import { siteKey } from '../../policy/named-sites.ts';
import { type Trace, shownSteps } from '../learned/build.ts';
import type { LearnedStep } from '../learned/types.ts';
import { LIMITS } from '../schema/check.ts';
import type { TaskJson, TaskSource } from '../schema/types.ts';
import { short } from '../teach/asks.ts';
import { idFor } from '../teach/names.ts';
import type { Doubted } from '../teach/proposal.ts';
import { inputWords, listed } from '../teach/receipt.ts';
import { sameTitle } from '../teach/titles.ts';
import { type FromExamples, inputsOf } from './inputs.ts';
import type { Shown, ShownField } from './shown.ts';

/** What the owner has shown as a task that is not kept yet. No example of theirs and no name of a control is in the task. */
export interface MadeOfShown {
  task: TaskJson;
  /** The way to the results. Null: code cannot go it by itself, so the bot looks for its own. */
  steps: LearnedStep[] | null;
  open: Doubted[];
}
const hostOf = (origin: string): string => new URL(origin).host.replace(/^www\./, '');
/** Rows with a price are what a lookup reads and compares. A search for words has none that code would know. */
const isTrip = (inputs: TaskJson['inputs']): boolean => inputs.some((i) => i.type !== 'text');

/** The way as steps for code: only names of controls and of inputs, and nothing where an example stands in one of them. */
function wayOf(shown: Shown, { uses, left }: FromExamples): LearnedStep[] | null {
  if (shown.rest.length > 0 || left.length > 0) return null;
  const trace: Trace[] = [{ did: 'open', path: shown.path }];
  for (const { fill, press } of shown.searches) {
    const fields = fill.map((f) => ({ f, use: uses.get(f) }));
    if (fields.some(({ use }) => use?.isSure !== true)) return null;
    trace.push({
      ...{ did: 'search', press },
      fill: fields.flatMap(({ f, use }) => {
        if (use === undefined) return [];
        const { input, part, as } = use;
        return [
          {
            ...{ at: f.at, isChoice: f.isChoice, input },
            ...(part === undefined ? {} : { part }),
            ...(as === undefined ? {} : { as }),
          },
        ];
      }),
    });
  }
  const steps = shownSteps(trace);
  const names = (steps ?? []).flatMap((s) => ('label' in s ? [s.label] : s.do === 'open' ? [s.path] : []));
  return names.some((name) => holdsExample(name, fieldsOf(shown))) ? null : steps;
}
const fieldsOf = (shown: Shown): ShownField[] => [...shown.searches.flatMap((s) => s.fill), ...shown.rest];
const holdsExample = (name: string, fields: readonly ShownField[]): boolean =>
  fields.some(({ value }) => {
    const [text, said] = [name.toLowerCase(), value.toLowerCase()];
    return said.length > 2 && (text.includes(said) || text.includes(encodeURIComponent(said)));
  });

/** Null: nothing that they typed is anything to ask for each time. */
export function madeOfShown(
  shown: Shown,
  o: {
    id: string;
    at: number;
    today: Day;
    taken: ReadonlySet<string>;
    titles: readonly string[];
    /** The owner's account there, when they signed in and there is only one. */
    account?: string;
  },
): MadeOfShown | null {
  const read = inputsOf(fieldsOf(shown), o.today);
  const inputs = read.inputs.slice(0, LIMITS.inputs);
  if (inputs.length === 0) return null;
  const host = hostOf(shown.origin);
  const label = short(host, LIMITS.line);
  const title = freeTitle(`Search ${host}`, o.titles);
  const source: TaskSource = {
    ...{ id: idFor(host, new Set()), label, origin: shown.origin, route: 'browser' },
    ...(o.account === undefined ? {} : { account: o.account }),
  };
  const texts = [
    ...(o.account === undefined ? [] : [`Sign in at ${label} with the owner's account`]),
    `Search ${label} with ${listed(inputs.map((i) => `[${i.name}]`))}`,
  ];
  const form = isTrip(inputs) ? 'comparison' : 'text';
  const task: TaskJson = {
    ...{ v: 1, id: o.id, name: idFor(title, o.taken), title },
    when: `Search ${label} with ${listed([...new Set(inputs.map(inputWords))])}`.slice(0, LIMITS.text),
    ...{ notFor: [], inputs, sources: [source] },
    steps: texts.map((text, i) => ({
      n: i + 1,
      text: text.slice(0, LIMITS.text),
      source: source.id,
      from: [],
    })),
    ...{ exact: false, rules: [], result: { form }, madeBy: 'owner' },
    taughtAt: new Date(o.at).toISOString(),
  };
  const steps = form === 'comparison' && read.inputs.length === inputs.length ? wayOf(shown, read) : null;
  const open: Doubted[] = [
    ...(shown.acts.length === 0
      ? []
      : [
          {
            what: `You also pressed something there to ${listed(shown.acts)}. That is no part of it: I ask you before I do such a thing.`,
            isLine: true as const,
          },
        ]),
    ...(shown.hasSecret && o.account === undefined
      ? [
          {
            what: 'You typed something into a field for a password, a code or a card. I never keep that, and I look there without your account until you name one.',
            isLine: true as const,
          },
        ]
      : []),
    {
      what:
        form === 'text'
          ? 'Tell me what you want to know from the results.'
          : 'Tell me how I should choose, such as the cheapest first.',
      isLine: true,
    },
  ];
  return { task, steps, open };
}
function freeTitle(title: string, taken: readonly string[]): string {
  for (let n = 1; ; n++) {
    const end = n === 1 ? '' : ` ${n}`;
    const name = `${short(title, LIMITS.title - end.length)}${end}`;
    if (!taken.some((x) => sameTitle(x, name))) return name;
  }
}

/** The task that already does what was shown: the same place alone, with the same to ask for. */
export const isShownAgain = (known: TaskJson, made: TaskJson): boolean => {
  const of = ({ sources, inputs }: TaskJson): string =>
    JSON.stringify([
      sources.map((s) => [siteKey(s.origin ?? ''), s.account ?? null]),
      inputs.map((i) => [i.name, i.type]),
    ]);
  return known.sources.length === 1 && of(known) === of(made);
};
