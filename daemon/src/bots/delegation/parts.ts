import type { Host } from '../../host.ts';
import type { Reader } from '../../engine/rows.ts';
import type { LinkedRunsPort } from '../../engine/types.ts';
import type { Logger } from '../../log.ts';
import type { AllowedChain } from '../../models/types.ts';
import type { Clock, EngineControl, Purger } from '../../ports.ts';
import type { PickModels } from '../../runtime/resolve-models.ts';
import type { IdPrefix } from '../../ids.ts';
import type { Store } from '../../store/index.ts';
import type { LabelStore, Tool } from '../../tools/types.ts';
import type { Roster } from '../roster.ts';
import { KeptBack } from './kept-back.ts';
import { Telling } from './sensitive.ts';
import { wasTakenBack } from './told.ts';

/**
 * What goes along with whatever this run gives to another bot or run (L89b, R-376): every rule of the owner for the tasks
 * that it works on, word for word, which code tells the other one in each of its requests. Null when there is none. It
 * throws when it cannot say, or when they are too long to go along, and then nothing goes.
 */
export type TaskBlock = (r: Reader, runId: string) => string | null;

declare module '../../host.ts' {
  interface PortMap {
    taskBlock: TaskBlock;
  }
}

/** What the parts of this module use of the others. */
export interface DelegationParts {
  clock: Clock;
  log: () => Logger;
  store: () => Store;
  newId: (p: IdPrefix) => string;
  linked: () => LinkedRunsPort;
  engine: () => EngineControl;
  labels: () => LabelStore;
  roster: () => Roster;
  tools: () => Tool[];
  pickModels: () => PickModels;
  allowed: () => AllowedChain;
  /**
   * Whether that run knows something for this question which the bot that asks may not hear. Never what (rule 21a).
   */
  holdsBack: (runId: string, question: string) => Promise<boolean>;
  taskBlock: () => TaskBlock | null;
  telling: Telling;
  keptBack: KeptBack;
  /** Without it nothing can be taken back, and so every doubt is asked about. */
  purger: () => Pick<Purger, 'reapply'> | null;
  /** The bytes of a blob, or null when it is gone. */
  blob: (sha256: string) => Buffer | null;
}

export function partsOf(h: Host, o: Pick<DelegationParts, 'newId' | 'blob'>): DelegationParts {
  const keptBack = new KeptBack({
    ...{ store: () => h.store, clock: h.clock },
    bots: (r) =>
      h
        .port('roster')
        .all(r)
        .map(({ slug, file }) => ({ slug, names: [slug, file?.name ?? slug] })),
  });
  return {
    ...{ clock: h.clock, log: () => h.log, store: () => h.store, ...o },
    linked: () => h.port('linkedRuns'),
    engine: () => h.port('engine'),
    labels: () => h.port('labels'),
    roster: () => h.port('roster'),
    tools: () => h.port('toolRegistry').all(),
    pickModels: () => h.port('pickModels'),
    allowed: () => h.port('allowedChain'),
    taskBlock: () => h.optional('taskBlock'),
    purger: () => h.optional('purger'),
    holdsBack: holdsBack(h),
    keptBack,
    telling: new Telling({
      blob: o.blob,
      canUndo: (r, from, to) => h.optional('purger') !== null && !wasTakenBack(r, from.threadId, to.bot),
      namesOf: (r, bot) => [bot, h.port('roster').find(r, bot)?.file?.name ?? bot],
      spokenOf: (r, threadId, to) => keptBack.since(r, threadId, to, 'anywhere'),
    }),
  };
}

const MOST_FOUND = 10;
const holdsBack =
  (h: Host): DelegationParts['holdsBack'] =>
  async (runId, question) => {
    const ctx = h.port('spaceContext').of(runId);
    const other = ctx.askedBy;
    if (other === null) return false;
    const asked = {
      ...{ ctx, text: question, limit: MOST_FOUND, maxTokens: 2_000 },
      ...{ kinds: ['fact' as const], purpose: 'tool' as const },
    };
    const [all, both] = await Promise.all([
      h.port('retriever').search(asked),
      h.port('retriever').search({ ...asked, onBehalfOf: other }),
    ]);
    const told = new Set(both.map((i) => i.ref));
    return all.some((i) => i.sensitivity === 'sensitive' && !told.has(i.ref));
  };
