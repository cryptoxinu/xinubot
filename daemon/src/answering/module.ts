import { onActionState, onRunEnd as runEnded } from '../engine/registry.ts';
import type { DaemonModule } from '../host.ts';
import { registerFacts } from '../policy/index.ts';
import { offeredBudget } from '../scheduler/offer.ts';
import { registerTriggerSource } from '../scheduler/triggers/port.ts';
import { type FlowParts, onRunEnd, onSent, onSigned, onStop, settleAll } from './flow.ts';
import { ANSWERS } from './open.ts';
import { SOURCE, TOOL } from './shape.ts';
import { ConversationSource } from './source.ts';
import { answeringTool } from './tool.ts';

/** An event of a conversation has at most so many characters, and each run reads them. */
const EVENT_CHARS = 8000;

/** Conversations that a bot goes on answering for the owner, on one sheet that they signed (L42d, R-731). */
export function answeringModule({ isOpen = ANSWERS.open }: { isOpen?: boolean } = {}): DaemonModule {
  let catchUp = (): void => undefined;
  return {
    name: 'answering',
    core: false,
    requires: ['toolRegistry', 'mandates', 'labels', 'spaceContext', 'firstCost'],
    wants: ['automations'],
    wire(h) {
      const store = (): typeof h.store => h.store;
      const p: FlowParts = {
        ...{ clock: h.clock, mandates: () => h.port('mandates'), automations: () => h.port('automations') },
        // When the owner is free is all of their calendar that such an answer may tell.
        tools: () => [
          ...['draft_message', `${TOOL}.done`],
          ...(h
            .port('toolRegistry')
            .all()
            .some((t) => t.name === 'calendar')
            ? ['calendar.free_busy']
            : []),
        ],
      };
      if (isOpen) {
        const tool = answeringTool({
          ...{
            store,
            mandates: () => h.port('mandates'),
            automations: () => h.port('automations'),
            tools: p.tools,
          },
          ...{ contextOf: (runId) => h.port('spaceContext').of(runId), labels: () => h.port('labels') },
          async budget({ prompt, ...at }) {
            const all = prompt.padEnd(prompt.length + EVENT_CHARS);
            const made = await offeredBudget(h.port('firstCost'), { prompt: all, model: 'primary' }, at);
            return made.perRunMicro;
          },
        });
        h.extend('toolRegistry', (r) => r.register(tool));
        registerTriggerSource(`registered:${SOURCE}`, new ConversationSource({ store, clock: h.clock }));
      }
      registerFacts(TOOL, '*', []);
      runEnded((t, runId) => {
        onRunEnd(p, t, runId);
      });
      onActionState('draft_message', 'send', (t, a) => {
        onSent(p, t, a);
      });
      h.extend('mandates', (m) => {
        if (isOpen)
          m.onSigned((t, id) => {
            onSigned(p, t, id);
          });
        m.onStop((t, id) => {
          onStop(p, t, id);
          return undefined;
        });
      });
      catchUp = () => {
        h.store.tx((t) => {
          settleAll(p, t);
        });
      };
    },
    async work(h, attempt) {
      await Promise.all([h.need('bots'), h.need('scheduler')]);
      if (!attempt.signal.aborted) catchUp();
    },
  };
}
