import { onActionState, registerEffect } from '../engine/registry.ts';
import type { DaemonModule, Host } from '../host.ts';
import { idMaker } from '../ids.ts';
import { registerFloor } from '../policy/index.ts';
import { mount } from '../routes.ts';
import { registerDraftAnswer } from '../voices/ports.ts';
import { sendEffect } from './effect.ts';
import { SEND } from './facts.ts';
import { floorsOfSend } from './floors.ts';
import { prepareRoute } from './prepare.ts';
import { repairDrafts } from './repair.ts';
import { DraftStates } from './states.ts';
import { sendTaps } from './undo.ts';

/**
 * What the owner sends really goes out (L13b): exactly what is on the card, once, to the people it names. No channel has
 * a name here. A connector brings its own with `registerSender` and `registerTargetBuilder`.
 */
export function outboundModule(): DaemonModule {
  let parts: ReturnType<typeof build> | null = null;
  return {
    name: 'outbound',
    core: false,
    requires: [
      ...(['drafts', 'voices', 'styleEvents', 'policy', 'contactsSent'] as const),
      ...(['effects', 'actionStates', 'signals'] as const),
    ],
    wire(h) {
      parts = build(h);
    },
    work: () => Promise.try(() => parts?.repair()),
    stop: () => Promise.try(() => parts?.stop()),
  };
}

function build(h: Host): { repair: () => void; stop: () => void } {
  const { clock, log } = h;
  const store = () => h.store;
  const drafts = () => h.port('drafts');
  const policy = () => h.port('policy');
  const effects = () => h.port('effects');
  const states = () => h.port('actionStates');
  const signals = () => h.port('signals');
  const contacts = () => h.port('contactsSent');

  let isStopping = false;

  const follow = new DraftStates({
    ...{ clock, log, drafts, contacts, states, signals },
    styles: () => h.port('styleEvents'),
  });
  registerEffect(sendEffect({ store, drafts, policy }));
  onActionState(SEND.tool, SEND.operation, (t, a) => follow.follow(t, a));
  h.extend('drafts', (d) => d.onChange((t, draft, change) => follow.changing(t, draft, change)));
  registerFloor(
    ...([SEND.tool, SEND.operation, null] as const),
    floorsOfSend((account, handle) => contacts().isFirstContact(account, handle, [])),
  );
  mount(
    'POST /drafts/{id}/prepare',
    prepareRoute({ ...{ store, clock, log, drafts, policy, effects }, voices: () => h.port('voices') }),
  );
  const taps = sendTaps({
    store,
    log,
    drafts,
    states,
    signals,
    effects,
    policy,
    isStopping: () => isStopping,
  });
  for (const [action, fn] of Object.entries(taps)) registerDraftAnswer(action, fn);

  return {
    repair: () =>
      void h.store.tx((t) =>
        repairDrafts(t, { log, drafts: drafts(), follow, states: states(), newId: idMaker(clock) }),
      ),
    stop: () => {
      isStopping = true;
    },
  };
}
