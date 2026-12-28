import { registerPressGate } from '../../browser/press-gate.ts';
import { othersFirst } from '../../clock.ts';
import { registerConnection, registerGuide } from '../../connections/registry.ts';
import { onActionState } from '../../engine/registry.ts';
import { mountTransient, onNoticeAction } from '../../gateway/mount.ts';
import type { DaemonModule } from '../../host.ts';
import { registerHandoff } from '../../outbound/handoff.ts';
import { registerSender } from '../../outbound/senders.ts';
import { registerAudience, registerFacts, registerFloor, signature } from '../../policy/index.ts';
import type { Store } from '../../store/index.ts';
import { HAND_OFF } from '../../tools/x/hand-off.ts';
import { X_TOOL, xTool } from '../../tools/x/index.ts';
import { DELETE_OWN } from '../../tools/x/take-back.ts';
import {
  registerCardPart,
  registerSampleSource,
  registerTargetBuilder,
  registerThreadSource,
} from '../../voices/ports.ts';
import { registerAccountTool } from '../../web/accounts.ts';
import { Http } from '../../web/http.ts';
import { masker } from '../shared/mask.ts';
import { XApi } from './api.ts';
import { pressesOnX, xPressGate } from './browser.ts';
import { xCardPart } from './card.ts';
import { Claims } from './claims.ts';
import { xDescriptor, xGuide } from './descriptor.ts';
import { XDrafting } from './drafting.ts';
import { xHandoff } from './hand-off.ts';
import { X, XConnector } from './index.ts';
import { MUST_LOOK_THERE, askInBrowser, askToLook, lookedInBrowser, lookedRoute } from './looked.ts';
import { Meter } from './meter.ts';
import { acceptDeletion, noteXPrices } from './prices.ts';
import { xSamples } from './sampler.ts';
import { SeenPosts } from './seen.ts';
import { XSender } from './send.ts';

export interface XPort {
  connector: XConnector;
  meter: Meter;
}
declare module '../../host.ts' {
  interface PortMap {
    x: XPort;
  }
}

/** The owner's own account at X (L44). It asks X for nothing until the owner has signed in there. */
export function xModule(o: {
  /** Only a test gives it: who signed the certificates of its internet. */
  ca?: string;
}): DaemonModule {
  let claims: Claims | null = null;
  let unsubscribe: (() => void) | undefined;
  return {
    name: X,
    core: false,
    requires: [
      ...(['connections', 'policy', 'toolRegistry', 'guardedDialer', 'redactor'] as const),
      ...(['budget', 'prices', 'labels'] as const),
    ],
    wire(h) {
      const { clock } = h;
      const store = (): Store => h.store;
      const log = () => h.log;
      /** Once the transaction that runs now is over. */
      const later = (event: string, work: () => void): void => {
        void othersFirst()
          .then(work)
          .catch((e: unknown) => {
            h.log.error(event, e, {});
          });
      };
      const http = new Http({
        ...{ dialer: () => h.port('guardedDialer'), clock },
        ...(o.ca === undefined ? {} : { ca: o.ca }),
      });
      const meter = new Meter({ prices: () => h.port('prices'), budget: () => h.port('budget') });
      const book = new Claims(clock);
      claims = book;
      const api = new XApi({
        ...{ http, clock, meter },
        remember: (histories) => store().tx((t) => book.remember(t, histories)),
      });
      const connections = () => h.port('connections');
      const connector = new XConnector({ clock, store, connections, api });
      registerGuide(xGuide);
      registerConnection(xDescriptor({ api: () => api, ask: () => connections().ask }));

      const mask = (text: string) => masker(h.port('redactor'))(text);
      const seen = new SeenPosts(clock);
      const about = { clock, store, x: connector, seen, claims: book, mask };
      const drafting = new XDrafting(about);
      const sender = new XSender({ ...about, drafting, meter, log, blobs: () => h.port('blobs') });
      const drafts = () => h.port('drafts');
      const card = xCardPart({ claims: book, sender });
      registerSender(X, sender);
      registerThreadSource(X, drafting);
      registerTargetBuilder(X, drafting);
      registerSampleSource(X, xSamples(about));
      registerCardPart(X, card);
      registerHandoff(
        X,
        xHandoff({
          ...{ store, claims: book, seen, drafts, card, drafting },
          states: () => h.port('actionStates'),
          later: (work) => {
            later('x.redraw', work);
          },
        }),
      );
      // Everybody reads a post, whoever it names or answers (R-159).
      registerAudience('draft_message', 'send', (target) =>
        target['channel'] === X ? { recipients: [], group: false, public: true } : null,
      );
      // The owner sees each post, whatever the mode, a permission or full access says, and also one that the browser makes.
      registerFloor('draft_message', 'send', X, () => [signature('public_post')]);
      registerFloor('browser', 'act', null, ({ target }) =>
        pressesOnX(target) ? [signature('public_post')] : [],
      );
      onActionState('draft_message', 'send', (t, a, from) => {
        if (
          (a.target as { channel?: string }).channel === X ||
          book.of(t, { from: 'action', ref: a.id }) !== null
        )
          sender.follow(t, a, from);
      });
      const gate = xPressGate({
        ...{ store, claims: book },
        // What throws takes everything of its transaction back, so the card is made in one of its own.
        mustLook: () => {
          later('x.must_look', () => {
            h.store.tx(askInBrowser);
          });
        },
      });
      registerPressGate(X, gate);
      onActionState('browser', '*', (t, a, from) => {
        gate.follow(t, a.id, from, a.state);
      });

      const tool = xTool({
        ...{ store, x: connector, mask, claims: book, meter, drafts, drafting, log },
        labels: (threadId) => h.port('labels').read(threadId).labels,
        neutral: (r, space) => h.port('voices').neutral(r, space),
        acceptPrice(t, actionId) {
          acceptDeletion(t, store, clock);
          const entry = { kind: 'per_item', provider: 'x', model: 'api', unit: 'x_delete' };
          h.optional('audit')?.append(t, { kind: 'price.set', body: { ...entry, action: actionId } });
        },
      });
      h.extend('toolRegistry', (r) => r.register(tool));
      registerFacts(X_TOOL, '*', []);
      registerFloor(X_TOOL, DELETE_OWN, null, () => [signature('takes_post_back')]);
      registerFloor(X_TOOL, HAND_OFF, null, ({ labels, target }) =>
        labels?.untrusted === true && target['isNamed'] !== true ? [signature('not_named')] : [],
      );
      registerAccountTool(X, X_TOOL);

      mountTransient(
        'POST /accounts/{id}/x-looked',
        lookedRoute({
          ...{ clock, store, log, x: connector },
          drafts: () => h.optional('drafts'),
          stands(t, draftId, deviceId) {
            h.port('handoffs').reported(t, draftId, deviceId);
          },
        }),
      );
      onNoticeAction(MUST_LOOK_THERE, (t, _card, action, c) => {
        if (action !== 'other') return;
        lookedInBrowser(t, c.deviceId, clock.now());
        return 'final';
      });
      h.provide('x', { connector, meter });
    },
    work({ clock, store }) {
      noteXPrices(store, clock);
      store.tx((t) => {
        claims?.cutOff(t);
        askToLook(t);
      });
      unsubscribe = store.onCommit((events) => {
        if (events.some((e) => e.type === 'thread.created')) store.tx(askToLook);
      });
      return Promise.resolve();
    },
    stop() {
      unsubscribe?.();
      return Promise.resolve();
    },
  };
}
