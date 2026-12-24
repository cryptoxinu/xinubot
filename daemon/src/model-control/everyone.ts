/**
 * Change for everyone (R-148, behaviour rule 8). Preview lists exactly which bots change, computing each bot's
 * effective choice the same way the resolver does (`selectionAt`, L40-A7), so a bot pinned at a narrower scope (its
 * own, or its space) is not listed as changing, and a change in mode or order is listed even when the first model is
 * the same. Apply is **one atomic operation** against the revision the preview was taken on: if the store moved on it
 * is refused (`StaleRevision`), so a change is never half-written. The returned `undo` is **single-use** and
 * **revision-checked**, and its inverse writes touch only the rows the apply touched, so a later edit of another bot
 * is never clobbered.
 */
import type { ModelRef } from '../models/types.ts';
import { selectionAt } from './resolver.ts';
import type { Role, Selection } from './types.ts';
import type { SelectionStore, SelectionWrite } from './store.ts';

export interface BotChange {
  bot: string;
  /** The bot's current first model, or null when it has no effective choice yet. */
  from: ModelRef | null;
  /** The model it changes to. */
  to: ModelRef | null;
  /** True when only the mode or order changes, not the first model. */
  settingsOnly: boolean;
}

export interface EveryonePlan {
  role: Role;
  choice: Selection;
  keepPerBot: boolean;
  /** The revision the preview was taken on; apply is refused if the store has moved past it. */
  revision: number;
  changes: BotChange[];
  /** The exact row writes the apply performs: the everyone default, and the per-bot rows it clears. */
  writes: SelectionWrite[];
}

export interface PreviewDeps {
  bots: () => string[];
  store: SelectionStore;
  /** The space a bot belongs to, so a space-level pin is seen as the narrower choice it is. */
  spaceOf?: (bot: string) => string | undefined;
}

const firstRef = (c: Selection | null): ModelRef | null => c?.refs[0] ?? null;
const sameRef = (a: ModelRef | null, b: ModelRef | null): boolean =>
  a?.provider === b?.provider && a?.model === b?.model && a?.profile === b?.profile;
const sameSelection = (a: Selection | null, b: Selection | null): boolean => {
  if (a === null || b === null) return a === b;
  if (a.mode !== b.mode || a.headroomPct !== b.headroomPct || a.refs.length !== b.refs.length) return false;
  return a.refs.every((r, i) => sameRef(r, b.refs[i] ?? null));
};

/** The ids of the config scopes that bear on a bot, in the resolver's own order (bot, then its space). */
const scopeIdsFor = (bot: string, deps: PreviewDeps): { bot: string; space?: string } => {
  const space = deps.spaceOf?.(bot);
  return space === undefined ? { bot } : { bot, space };
};

export function previewEveryone(
  role: Role,
  choice: Selection,
  o: { keepPerBot: boolean },
  deps: PreviewDeps,
): EveryonePlan {
  const { store } = deps;
  const revision = store.revision();
  const changes: BotChange[] = [];
  const writes: SelectionWrite[] = [{ key: { kind: 'everyone', role }, choice }];

  for (const bot of deps.bots()) {
    const ids = scopeIdsFor(bot, deps);
    const now = selectionAt(role, ids, store)?.selection ?? null;
    const perBot = store.read({ kind: 'bot', id: bot, role });
    // After: the everyone slot becomes `choice`; a per-bot pin is dropped unless the owner keeps it.
    const dropPerBot: SelectionWrite[] =
      o.keepPerBot || perBot === null ? [] : [{ key: { kind: 'bot', id: bot, role }, choice: null }];
    const afterStore = overlay(store, [{ key: { kind: 'everyone', role }, choice }, ...dropPerBot]);
    const after = selectionAt(role, ids, afterStore)?.selection ?? null;
    if (!sameSelection(now, after)) {
      changes.push({
        bot,
        from: firstRef(now),
        to: firstRef(after),
        settingsOnly: sameRef(firstRef(now), firstRef(after)),
      });
    }
    if (!o.keepPerBot && perBot !== null) writes.push({ key: { kind: 'bot', id: bot, role }, choice: null });
  }
  return { role, choice, keepPerBot: o.keepPerBot, revision, changes, writes };
}

/** A read-only view of the store with a few pending writes layered on, for computing the "after" effective choice. */
function overlay(store: SelectionStore, writes: SelectionWrite[]): SelectionStore {
  const keyOf = (k: { kind: string; id?: string; role: Role }): string => `${k.kind}:${k.id ?? ''}:${k.role}`;
  const pending = new Map(writes.map((w) => [keyOf(w.key), w.choice]));
  return new Proxy(store, {
    get(target, prop, receiver) {
      if (prop === 'read') {
        return (key: Parameters<SelectionStore['read']>[0]): Selection | null =>
          pending.has(keyOf(key)) ? (pending.get(keyOf(key)) ?? null) : target.read(key);
      }
      return Reflect.get(target, prop, receiver) as unknown;
    },
  });
}

export interface Undo {
  /** Runs at most once; refuses (done false) if already run or if the store moved on since the apply. */
  undo: () => { done: boolean; reason?: 'already' | 'stale' };
}

/** Apply the plan as one transaction against its revision and return an exact, single-use undo. */
export function applyEveryone(plan: EveryonePlan, deps: { store: SelectionStore }): Undo {
  const { store } = deps;
  const applied = store.apply(plan.revision, plan.writes); // throws StaleRevision if the store moved on
  let spent = false;
  let undoRevision = applied.revision;
  return {
    undo: (): { done: boolean; reason?: 'already' | 'stale' } => {
      if (spent) return { done: false, reason: 'already' };
      try {
        store.apply(undoRevision, applied.inverse);
      } catch {
        return { done: false, reason: 'stale' };
      }
      spent = true;
      undoRevision = store.revision();
      return { done: true };
    },
  };
}
