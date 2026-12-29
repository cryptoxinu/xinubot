import { randomUUID } from 'node:crypto';
import { grantLimit } from '../connectors/shared/send-guard.ts';
import { onActionState, registerEffect, registerSystemJob } from '../engine/registry.ts';
import type { Reader } from '../engine/rows.ts';
import { registerAnswerRef } from '../gateway/mount.ts';
import type { DaemonModule, Host } from '../host.ts';
import { idMaker } from '../ids.ts';
import { registerFloor, registerGrantLimit } from '../policy/index.ts';
import { mount } from '../routes.ts';
import { registerBriefSection } from '../scheduler/brief.ts';
import { openOf } from '../store/index.ts';
import {
  registerDraftAnswer,
  registerReleaseHeld,
  registerSendAnswer,
  registerSendIfAllowed,
  registerSettling,
} from '../voices/ports.ts';
import { mountActivity, morningLine } from './activity.ts';
import { sendEffect } from './effect.ts';
import { SEND } from './facts.ts';
import { floorsOfSend } from './floors.ts';
import { HandoffBook, type Handoffs, MESSAGES, registerHandoff } from './handoff.ts';
import { prepareRoute } from './prepare.ts';
import { UndoTime } from './release.ts';
import { repairDrafts } from './repair.ts';
import { type ReplyDrafts, startReplyDraft } from './reply-draft.ts';
import { heldToDraft, sendIfAllowedBy, sendingHeld } from './send-if-allowed.ts';
import { onSent } from './senders.ts';
import { DraftStates } from './states.ts';
import { sendTaps } from './undo.ts';

declare module '../host.ts' {
  interface PortMap {
    handoffs: Handoffs;
    /** "Draft a reply" on an item of a digest. */
    replyDrafts: ReplyDrafts;
  }
}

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
      'policy',
      'ownerOrder',
      'contactsSent',
      'effects',
      'actionStates',
      'signals',
      'engine',
      'audit',
    ],
    wants: ['drafts', 'voices', 'styleEvents'],
    wire(h) {
      parts = build(h);
    },
    work: () => Promise.try(() => parts?.repair()),
    stop: async () => parts?.stop(),
  };
}

/** Those that go by themselves once the owner has said who writes. */
const heldDrafts = (r: Reader): string[] =>
  r
    .prepare(
      `SELECT id FROM drafts WHERE state = 'open' AND action_id IS NULL AND context ->> '$.toGo.held' = 1
         AND context ->> '$.takenOver' IS NULL ORDER BY created_at, rowid`,
    )
    .all()
    .map((d) => String(d['id']));

function build(h: Host): { repair: () => void; stop: () => Promise<void> } {
  const { clock, log } = h;
  const store = () => h.store;
  const drafts = () => h.port('drafts');
  const policy = () => h.port('policy');
  const effects = () => h.port('effects');
  const states = () => h.port('actionStates');
  const signals = () => h.port('signals');
  const contacts = () => h.port('contactsSent');

  let isStopping = false;

  const newId = idMaker(clock);
  const follow = new DraftStates({
    ...{ clock, log, drafts, contacts, states, signals },
    styles: () => h.port('styleEvents'),
  });
  const handoffs = new HandoffBook({
    ...{ store, clock, log, newId, drafts, states, follow, randomId: randomUUID },
    audit: () => h.port('audit'),
  });
  const effect = sendEffect({ store, drafts, policy });
  const voices = () => h.port('voices');
  registerEffect(heldToDraft(effect, { store, clock, drafts, voices }));
  const undoTime = new UndoTime({ store, clock });
  onActionState(SEND.tool, SEND.operation, (t, a) => {
    undoTime.moved(t, a);
    follow.follow(t, a);
  });
  h.extend('drafts', (d) => {
    d.onChange((t, draft, change) => {
      follow.changing(t, draft, change);
      handoffs.ended(t, draft, change);
    });
    d.onPurge((t, draftId) => handoffs.purged(t, draftId));
  });
  registerGrantLimit(SEND.tool, SEND.operation, grantLimit);
  registerFloor(
    ...([SEND.tool, SEND.operation, null] as const),
    floorsOfSend((account, handle) => contacts().isFirstContact(account, handle, [])),
  );
  mount(
    'POST /drafts/{id}/prepare',
    prepareRoute({ store, clock, log, drafts, policy, effects, voices, newId }),
  );
  mountActivity({ clock, drafts });
  registerBriefSection('Done for you', (space, _, since) =>
    Promise.try(() => ({ items: store().readTx((r) => morningLine(r, space, since)), accounts: [] })),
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
  registerHandoff('apple_messages', MESSAGES);
  registerDraftAnswer('handoff', handoffs.start);
  registerDraftAnswer('reported_sent', handoffs.end('reported'));
  registerDraftAnswer('not_sent', handoffs.end('not_sent'));
  registerSettling(handoffs.settle);
  registerAnswerRef('handoff', (t, id, deviceId) => ({ ...handoffs.words(t, id, deviceId) }));
  const sends = sendIfAllowedBy({
    ownerOrder: () => h.port('ownerOrder'),
    ...{ store, clock, log, drafts, policy, effects, states, signals, effect, voices, undoTime },
  });
  registerSendIfAllowed(sends.ifAllowed);
  registerSendAnswer(sends.answer);
  /** One after the other, as two for the same person may be among them. */
  let released = Promise.resolve();
  const releaseHeld = (): Promise<void> => {
    released = released
      .then(async () => {
        if (isStopping || h.optional('drafts') === null) return;
        const { ids, busy } = store().readTx((r) => ({ ids: heldDrafts(r), busy: sendingHeld(r) }));
        for (const id of ids) if (!isStopping) await sends.release(id, busy);
      })
      .catch((e: unknown) => {
        log.error('outbound.release', e);
      });
    return released;
  };
  // The owner has answered here, or one of them has gone and the next may. When they answer elsewhere, nobody says so: it is
  // looked at.
  onSent((t, { context: c }) => {
    if (c.asksWho === undefined && c.ownAnswer === undefined && c.toGo?.held !== true) return;
    openOf(t).afterCommit.push(() => void clock.setTimer(0, () => void releaseHeld()));
  });
  registerReleaseHeld(releaseHeld);
  registerSystemJob('drafts-held', 'every@5m', releaseHeld);
  h.provide('handoffs', handoffs);
  h.provide('replyDrafts', { start: (t, i) => startReplyDraft(t, h, i) });

  return {
    repair: () =>
      h.store.tx((t) => {
        repairDrafts(t, { log, drafts: drafts(), follow, states: states(), newId });
        handoffs.repair(t);
      }),
    stop: () => {
      isStopping = true;
      return released;
    },
  };
}
