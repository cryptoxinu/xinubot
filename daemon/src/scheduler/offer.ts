import type { Automation } from './automation.ts';

/** The one automation that proposes better ways to do things (L27b). Code alone makes it, and it is offered on words of ours. */
export const LEARN_LOOP = 'learn-loop';
/** The operation whose row in the list of full access lets the owner turn it on without a signature. */
export const LEARNING = ['skill_admin', 'learn'] as const;

/** What the first request of a run can cost at worst, in millionths of a dollar. Null: nobody knows the price. */
export type FirstCost = (o: {
  bot: string;
  space: string;
  role: 'talk' | 'background';
  bytes: number;
}) => Promise<number | null>;
declare module '../host.ts' {
  interface PortMap {
    firstCost: FirstCost;
  }
}

const STEP = 50_000;
/** With no price that anybody knows. The owner sees it on the card, as any other. */
const UNKNOWN = 100_000;
const RUNS_A_DAY = 5;
const CONTEXT_CHARS = 8000;

/** Rule 22: four times the worst first request, up to the next five cents, and five runs a day. */
export async function offeredBudget(
  first: FirstCost | null,
  a: Pick<Automation, 'prompt' | 'gate' | 'model'>,
  o: { bot: string; space: string },
): Promise<Automation['budget']> {
  const bytes = Buffer.byteLength(a.prompt ?? '') + (a.gate === undefined ? 0 : CONTEXT_CHARS);
  const cost = await first?.({ ...o, role: a.model === 'primary' ? 'talk' : 'background', bytes });
  return budgetFor(cost ?? null);
}
export const budgetFor = (firstCost: number | null): Automation['budget'] => {
  const perRunMicro = firstCost === null ? UNKNOWN : Math.max(1, Math.ceil((4 * firstCost) / STEP)) * STEP;
  return { perRunMicro, perDayMicro: RUNS_A_DAY * perRunMicro };
};
