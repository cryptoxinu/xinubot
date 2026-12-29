import { automationWork, intentOf } from '../engine/module.ts';
import { onRunEnd } from '../engine/registry.ts';
import { findRun } from '../engine/rows.ts';
import { isOn } from '../features/switches.ts';
import type { Host } from '../host.ts';
import { idMaker } from '../ids.ts';
import { registerFacts } from '../policy/index.ts';
import { isAlsoAsked } from '../policy/owners-run.ts';
import { names, toolsOf } from '../policy/settings.ts';
import type { Store } from '../store/index.ts';
import { toolCall } from './call.ts';
import { Executor } from './executor.ts';
import { ThreadLabels } from './labels.ts';
import type {} from './ports.ts';
import { Tools } from './registry.ts';
import { TOOL_SEARCH, toolSearch } from './search.ts';

/** Whether this bot may propose such an effect outside, by the owner's list of its tools. Without it none is left out. */
function mayUse(store: Store, bot: string, tool: string, operation: string): boolean {
  const allowed = store.readTx((r) => toolsOf(r, bot));
  return allowed === null || names(allowed, tool, operation);
}
/** What an automation began finds only the tools that its version names, and what the owner can ask for beside its work. */
function isLeft(store: Store, runId: string, tool: string, operation: string): boolean {
  return store.readTx((r) => {
    const root = findRun(r, findRun(r, runId)?.rootId ?? '');
    const work = root === null ? null : automationWork(r, root);
    return work === null || names(work.tools, tool, operation) || isAlsoAsked(r, runId, tool, operation);
  });
}

/** The registry with its two own tools, the labels and the executor, on the ports of this host. In `wire` only. */
export function wireTools(h: Host): { tools: Tools; labels: ThreadLabels; executor: Executor } {
  const store = (): Store => h.store;
  const tools = new Tools();
  const labels = new ThreadLabels(store);
  h.provide('toolRegistry', tools);
  h.provide('labels', labels);
  tools.register(toolCall);
  tools.register(
    toolSearch({
      tools,
      log: () => h.log,
      isOn: (feature, bot) => store().readTx((r) => isOn(r, feature, bot)),
      mayUse: ({ bot, runId }, tool, operation) => {
        if (!isLeft(store(), runId, tool, operation)) return false;
        const own = tools.all().find((t) => t.name === tool);
        const effect = own?.operations[operation]?.effect;
        // Only effects outside are in that list: reads and writes inside follow the space (L11, rule 20).
        const isInside = typeof effect === 'string' && effect !== 'external_effect';
        return isInside || mayUse(store(), bot, tool, operation);
      },
    }),
  );
  // It looks in the list of tools and tells nobody outside. `tool_call` is judged as the tool that it names.
  registerFacts(TOOL_SEARCH, '*', []);
  const executor = new Executor({
    ...{ clock: h.clock, log: () => h.log, store, tools, labels, intent: intentOf },
    newId: idMaker(h.clock),
    blobs: () => h.port('blobs'),
    redactor: () => h.port('redactor'),
    policy: () => h.port('policy'),
    holds: () => h.optional('computerHolds'),
    vaultUse: () => h.optional('vaultUse'),
    cite: (runId, text) => h.optional('citations')?.render(runId, text) ?? text,
    need: (module) => h.need(module),
    whyOff: (module) => h.health().find((x) => x.module === module)?.reason,
  });
  onRunEnd((t, runId) => {
    executor.endOf(t, runId);
  });
  return { tools, labels, executor };
}
