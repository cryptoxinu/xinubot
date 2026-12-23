/**
 * Change for everyone (R-148, behaviour rule 8). Preview lists exactly which bots change and what they change from;
 * apply sets the one everyone-level default in a single transaction and, unless the owner keeps per-bot choices, clears
 * them; the returned `undo` restores the prior everyone default and every per-bot choice exactly. The in-memory store
 * applies synchronously; the database-backed store wraps `apply` in one `store.tx`, so a crash leaves either the whole
 * change or none of it.
 */
import type { Choice, ModelRef, Role } from './contracts.ts';
import type { SelectionStore } from './store.ts';

export interface BotChange {
  bot: string;
  /** The bot's current first model, or null when it has no choice yet. */
  from: ModelRef | null;
  /** The model it changes to. */
  to: ModelRef | null;
}
export interface EveryonePlan {
  role: Role;
  choice: Choice;
  changes: BotChange[];
}

const firstRef = (c: Choice | null): ModelRef | null => c?.refs[0] ?? null;
const sameRef = (a: ModelRef | null, b: ModelRef | null): boolean =>
  a?.provider === b?.provider && a?.model === b?.model && a?.profile === b?.profile;

/**
 * Which bots change if `choice` becomes the everyone default. `keepPerBot` keeps a bot's own choice (so a bot with one
 * does not change); without it every bot moves to the new default.
 */
export function previewEveryone(
  role: Role,
  choice: Choice,
  o: { keepPerBot: boolean },
  deps: { bots: () => string[]; store: SelectionStore },
): EveryonePlan {
  const to = firstRef(choice);
  const changes: BotChange[] = [];
  for (const bot of deps.bots()) {
    const perBot = deps.store.read({ kind: 'bot', id: bot, role });
    const effectiveNow = firstRef(perBot) ?? firstRef(deps.store.read({ kind: 'everyone', role }));
    const effectiveAfter = o.keepPerBot && perBot !== null ? firstRef(perBot) : to;
    if (!sameRef(effectiveNow, effectiveAfter)) changes.push({ bot, from: effectiveNow, to: effectiveAfter });
  }
  return { role, choice, changes };
}

export interface Undo {
  undo: () => void;
}

/** Apply the plan as one transaction and return an exact undo. */
export function applyEveryone(
  plan: EveryonePlan,
  o: { keepPerBot: boolean },
  deps: { bots: () => string[]; store: SelectionStore },
): Undo {
  const { store } = deps;
  const priorEveryone = store.read({ kind: 'everyone', role: plan.role });
  const priorBots = new Map<string, Choice | null>();
  for (const bot of deps.bots()) priorBots.set(bot, store.read({ kind: 'bot', id: bot, role: plan.role }));

  store.everyone(plan.role, plan.choice);
  if (!o.keepPerBot) {
    for (const [bot, prior] of priorBots) if (prior !== null) store.setBot(bot, plan.role, null);
  }

  return {
    undo: () => {
      store.everyone(plan.role, priorEveryone);
      for (const [bot, prior] of priorBots) store.setBot(bot, plan.role, prior);
    },
  };
}
