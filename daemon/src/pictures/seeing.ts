import type { ModelChoice } from '../model-control/module.ts';
import type {
  AllowedChain,
  ContextPolicy,
  ModelClient,
  ModelControl,
  ModelRef,
  Prices,
  Skipped,
} from '../models/types.ts';
import { speaksFor } from '../model-control/labels.ts';
import type { ChosenEyes } from './types.ts';

/** What a reading is about: one picture, a question and a short answer. */
const USUAL = { requestBytes: 2_000, ratio: null, images: 1, maxOutputTokens: 400 };
/** More are not tried for one picture. */
const MOST = 4;

export interface SeeingParts {
  client: () => ModelClient;
  allowed: () => AllowedChain;
  control: () => ModelControl | null;
  choice: () => ModelChoice | null;
  prices: () => Prices;
}

/**
 * The models that could look at a picture now, under the rules of the space (rules 15 and 16): what the owner has chosen
 * for pictures, then the cheapest.
 */
export async function seeingModels(
  p: SeeingParts,
  policy: ContextPolicy,
  at: { bot: string; threadId: string; space: string },
): Promise<ModelRef[] | { none: 'no_model' | 'not_allowed' }> {
  const known = await p.client().catalogue();
  const sees = (r: ModelRef): boolean =>
    known.some((m) => m.provider === r.provider && m.model === r.model && m.capabilities.includes('images'));
  const cost = (r: ModelRef): number => {
    try {
      return p.prices().worstCase(r, USUAL).micro;
    } catch {
      return Infinity; // without a price it is not asked
    }
  };
  const chosen = p.choice()?.resolve('vision', at, policy);
  const cheap = known
    .filter((m) => m.capabilities.includes('images'))
    .map(({ provider, model }): ModelRef => ({ provider, model }))
    .map((ref) => ({ ref, cost: cost(ref) }))
    .filter((x) => x.cost < Infinity)
    .sort((a, b) => a.cost - b.cost)
    .map((x) => x.ref)
    // A bot that is kept to an agent has its pictures looked at there too (R-736).
    .flatMap((ref) => keptFor(p, at.bot, ref));
  const wanted = [...(chosen?.role === 'vision' ? chosen.chosen.filter(sees) : []), ...cheap];
  if (wanted.length === 0) return { none: 'no_model' };
  const allowed = p.allowed()(wanted, policy);
  if (allowed.length === 0) return { none: 'not_allowed' };
  const control = p.control();
  const open =
    control === null
      ? allowed
      : control
          .choices(allowed, policy)
          // A plan is used by the program of its vendor alone, which reads no picture for somebody else.
          .flatMap((c) => (c.skipped === undefined && control.runtimeOf(c.ref) === null ? [c.ref] : []));
  return open.length === 0 ? { none: 'no_model' } : open.slice(0, MOST);
}

/** The model itself, or for a bot that is kept to an agent the one of that sign-in alone. */
function keptFor(p: Pick<SeeingParts, 'control' | 'choice'>, bot: string, ref: ModelRef): ModelRef[] {
  const choice = p.choice();
  if (choice === null || !choice.isKept(bot)) return [ref];
  return (p.control()?.profiles() ?? [])
    .filter((x) => x.provider === ref.provider)
    .map(({ profile }) => ({ ...ref, profile }))
    .filter((x) => choice.mayAsk(bot, x));
}

/** Those of the owner's models that see pictures and may get this, whether or not the daemon could ask them itself. */
export function ableModels(p: Pick<SeeingParts, 'allowed' | 'control'>, policy: ContextPolicy): ModelRef[] {
  const control = p.control();
  const all = (control?.profiles() ?? []).flatMap(({ provider, profile, usable }): ModelRef[] =>
    !usable
      ? []
      : (control?.models(profile) ?? [])
          .filter((m) => m.capabilities.includes('images'))
          .map(({ model }) => ({ provider, model, profile })),
  );
  return p.allowed()(all, policy);
}

/** Whom the owner chose for pictures before the model that answers, or null when nobody else is meant to look. */
export function chosenEyes(
  p: Pick<SeeingParts, 'allowed' | 'control' | 'choice'>,
  policy: ContextPolicy,
  at: { bot: string; threadId: string; space: string },
  answering: ModelRef,
): ChosenEyes | null {
  const found = p.choice()?.resolve('vision', at, policy);
  if (found?.role !== 'vision') return null;
  const own = found.chosen.findIndex((r) => speaksFor(r, answering));
  const before = own < 0 ? found.chosen : found.chosen.slice(0, own);
  if (before.length === 0) return null;
  const control = p.control();
  if (control === null) return { chain: p.allowed()(before, policy), passed: [] };
  const all = control
    .choices(before, policy)
    .map(({ ref, skipped }): { ref: ModelRef; skipped?: Skipped } =>
      skipped !== undefined
        ? { ref, skipped }
        : control.runtimeOf(ref) === null
          ? { ref }
          : { ref, skipped: { ref, why: 'unsupported', detail: 'only the program of its vendor uses it' } },
    );
  return {
    chain: all.flatMap((c) => (c.skipped === undefined ? [c.ref] : [])),
    passed: all.flatMap((c) => c.skipped ?? []),
  };
}
