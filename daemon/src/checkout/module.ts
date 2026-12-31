import type { DigestItem } from '@xinu/proto';
import type {} from '../browser/module.ts';
import type {} from '../connectors/mail/module.ts';
import { onActionState } from '../engine/registry.ts';
import { readRun } from '../engine/rows.ts';
import type { DaemonModule, Host } from '../host.ts';
import { outsideName } from '../policy/outside-name.ts';
import { registerFacts, registerHelperGated, registerPurchase } from '../policy/index.ts';
import { elsewhere } from '../vault/use/elsewhere.ts';
import { cardsFor } from '../vault/use/items.ts';
import type { WantedBy } from '../vault/use/port.ts';
import { registerBriefSection } from '../scheduler/brief.ts';
import type {} from '../web/module.ts';
import { totalText } from './cart.ts';
import { PAY, TOOL } from './names.ts';
import { type Purchase, endLeft, move, paidSince, purchaseOf } from './purchases.ts';
import { CHECKOUT } from './switch.ts';
import { ChromeTill, type Till } from './till.ts';
import { buyTool } from './tool.ts';

export interface CheckoutOptions {
  /** For tests. Else it is as the switch says. */
  isOpen?: boolean;
  /** Only a test plays the page of a shop. */
  till?: Till;
  /** Only a test gives it: the origins of a payment service that is its own. */
  listed?: readonly string[];
}

/** Pays at a shop with a card that the owner keeps in the vault (L83). While it is off, any payment stays blocked. */
export function checkoutModule(o: CheckoutOptions = {}): DaemonModule {
  const isOpen = (): boolean => o.isOpen ?? CHECKOUT.open;
  let begun = 0;
  let isTidy = false;
  return {
    name: 'checkout',
    core: false,
    requires: ['toolRegistry'],
    wants: ['signInBrowser', 'vaultUse', 'addressRecord', 'mail'],
    wire(h) {
      const { clock } = h;
      begun = clock.now();
      const till = o.till ?? chromeTill(h, o.listed);
      h.extend('toolRegistry', (r) => {
        r.register(
          buyTool({
            ...{ clock, till, store: () => h.store, log: () => h.log },
            isOpen: () => isOpen() && h.optional('vaultUse')?.isOpen() === true,
            giver: () => h.port('vaultUse').giver(),
            addresses: () => h.port('addressRecord'),
            mail: () => h.optional('mail')?.connector ?? null,
          }),
        );
      });
      registerFacts(TOOL, '*', []);
      registerHelperGated(TOOL, PAY, null);
      if (isOpen()) registerPurchase(TOOL, PAY);
      h.extend('vaultUse', (v) => {
        v.uses(TOOL, wanted);
      });
      registerBriefSection('Paid', (space, _now, since) =>
        Promise.resolve({
          accounts: [],
          items: h.store.readTx((r) => paidSince(r, space, since)).map(lineOf),
        }),
      );
      // What the look-up or the owner says of it later is what counts for the limits and for the next purchase.
      onActionState(TOOL, PAY, (t, a) => {
        if (a.state === 'confirmed') move(t, a.id, 'paid', clock.now());
        if (a.state === 'unconfirmed' && purchaseOf(t, a.id)?.state === 'sent')
          move(t, a.id, 'unknown', clock.now());
        if (a.state === 'failed' && !move(t, a.id, 'released', clock.now()))
          move(t, a.id, a.stateReason === 'owner' ? 'failed' : 'unknown', clock.now());
      });
    },
    work(h) {
      if (isTidy) return Promise.resolve();
      isTidy = true;
      h.store.tx((t) => {
        endLeft(t, h.clock.now(), begun);
      });
      return Promise.resolve();
    },
  };
}

const lineOf = (p: Purchase): DigestItem => {
  const at = outsideName(URL.parse(p.shop)?.host ?? 'a shop');
  return {
    ...{ id: `paid/${p.id}`, title: `${totalText(p)} at ${at}`, asksOwner: false, actions: [] },
    summary: p.state === 'paid' ? 'Paid with a card in your vault.' : 'Nobody knows whether this was paid.',
    source: { kind: 'xinu', ref: `purchase:${p.id}` },
  };
};

const chromeTill = (h: Host, listed?: readonly string[]): Till =>
  new ChromeTill({
    ...{ browser: () => h.port('signInBrowser'), clock: h.clock },
    ...(listed === undefined ? {} : { listed }),
  });

/** The card of an action, as it is now. */
const wanted: WantedBy = (r, a, { item, version, fields, place }) => {
  const card = cardsFor(r, readRun(r, a.runId)).find((k) => k.item === item && k.version === version);
  if (card === undefined) return null;
  return {
    ...{ item, version, fields, place, kind: card.kind, title: card.title, hint: card.hint },
    keptFor: elsewhere(card.places, place),
  };
};
