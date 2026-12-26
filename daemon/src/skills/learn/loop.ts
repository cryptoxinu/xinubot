import type { Automation } from '../../scheduler/automation.ts';
import { dollars } from '../../scheduler/cost-line.ts';
import { LEARN_LOOP } from '../../scheduler/offer.ts';
import type { Finding, FindingKind } from './collect.ts';

export const LEARN_GATE = 'learn.findings';
/** What a run of the loop works with, as far as the bot has it: to read the cases, and to propose. */
export const LOOP_TOOLS = ['skill', 'skill_admin', 'session_search'] as const;
const LONGEST_NAME = 40;

const PROMPT = `Load the skill \`${LEARN_LOOP}\` and follow it. The message beside this one names what was found in the past weeks.
Read the cases first. Propose at most three changes with \`skill_admin.propose\`, each with the ids of at least two cases
as its evidence. To propose nothing is a good result.`;

/** Once a week, in the night, for one bot in one space. It writes nothing and proposes. */
export const loopAutomation = (o: {
  bot: string;
  space: string;
  tools: string[];
  budget: Automation['budget'];
}): Automation => ({
  ...{ name: `What ${o.bot} could do better`, slug: LEARN_LOOP, prompt: PROMPT },
  ...{ trigger: { kind: 'cron', expr: '0 3 * * 0', tz: 'owner' }, gate: { builtin: LEARN_GATE, params: {} } },
  ...{ delivery: { space: o.space, notify: 'log' }, tools: o.tools, model: 'background' },
  // It runs once a week, so no day costs more than one run.
  budget: { perRunMicro: o.budget.perRunMicro, perDayMicro: o.budget.perRunMicro },
  ...{ missed: 'skip', priority: 'low', provenance: 'template' },
});

const FROM: Readonly<Record<FindingKind, string>> = {
  corrected: 'what you corrected',
  loaded_corrected: 'what you corrected',
  other_way: 'what it had to try twice',
  series: 'what it does the same way each time',
  unused: 'what it learnt and never used',
};
export interface OfferWords {
  title: string;
  why: string;
}
/** The question to the owner. `found`: none when they asked for it themself. */
export function offerWords(name: string, found: readonly Finding[], perRunMicro: number): OfferWords {
  const bot = name.length > LONGEST_NAME ? `${name.slice(0, LONGEST_NAME - 1).toWellFormed()}…` : name;
  const cost = `At most ${dollars(perRunMicro)} dollars a week.`;
  if (found.length === 0)
    return {
      title: `${bot} can look for what it could do better`,
      why: `Once a week, and each change is yours to decide. ${cost}`,
    };
  const from = [...new Set(found.map((f) => FROM[f.kind]))].slice(0, 2).join(' and ');
  return {
    title: `${bot} could do ${found.length} things better`,
    why: `From ${from}. Let it propose changes each week? ${cost}`,
  };
}
export const inOneLine = ({ title, why }: OfferWords): string =>
  /^From /.test(why) ? `${title}, f${why.slice(1)}` : `${title}. ${why}`;
