import { intentOf } from '../engine/module.ts';
import { policyItem } from '../engine/rows.ts';
import type { Host } from '../host.ts';
import type { Store } from '../store/index.ts';
import { toolCall } from './call.ts';
import { Executor } from './executor.ts';
import { ThreadLabels } from './labels.ts';
import type {} from './ports.ts';
import { Tools } from './registry.ts';
import { toolSearch } from './search.ts';

/** `<bot>.tools.allow`: the tools whose effects outside a bot may propose. Without it no tool is left out. */
function mayUse(store: Store, bot: string, tool: string, operation: string): boolean {
  const allowed = store.readTx((r) => policyItem(r, 'bot_permission', `${bot}.tools.allow`));
  if (allowed === undefined) return true;
  const server = tool.startsWith('mcp:') ? tool.split(':', 2).join(':') : tool;
  return Array.isArray(allowed) && [tool, server, `${tool}.${operation}`].some((x) => allowed.includes(x));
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
      mayUse: (bot, tool, operation) => {
        const own = tools.all().find((t) => t.name === tool);
        // Reading is not in that list: the policy judges it by other things.
        return own?.operations[operation]?.effect === 'read' || mayUse(store(), bot, tool, operation);
      },
    }),
  );
  const executor = new Executor({
    ...{ clock: h.clock, log: () => h.log, store, tools, labels, intent: intentOf },
    blobs: () => h.port('blobs'),
    redactor: () => h.port('redactor'),
    policy: () => h.port('policy'),
    need: (module) => h.need(module),
    whyOff: (module) => h.health().find((x) => x.module === module)?.reason,
  });
  return { tools, labels, executor };
}
