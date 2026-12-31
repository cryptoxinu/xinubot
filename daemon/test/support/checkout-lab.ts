import type { TestContext } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { RawBill, RawSum } from '../../src/checkout/bill-in-page.ts';
import type { OrdersPage, Paid, PayOrder, Reading, Till } from '../../src/checkout/till.ts';
import type { Turn } from './scripted-provider/script.ts';
import { SHOP, type UseLab, useLab } from './vault-use-lab.ts';

/** An invented card: its number passes the check of the form and belongs to nobody. */
export const NUMBER = '4242 4242 4242 4242';
/** Another one of the same kind. */
export const SECOND_NUMBER = '4111 1111 1111 1111';
export const CODE = '847';
const PLACE = { kind: 'site', origin: SHOP } as const;

type Line = [label: string, sum: string, more?: Partial<RawSum>];
/** What the page of a shop has to say, as the reader in the page gives it. */
export function billOf(lines: Line[], more: Partial<RawBill> = {}): RawBill {
  const sums = lines.map(([label, text, o], i): RawSum => ({
    ...{ text, label, row: `${label} ${text}`, rowId: 10 + i, within: [3, 2, 1] },
    ...{ struck: false, button: false, unseen: false, odd: null },
    ...o,
  }));
  return {
    ...{ origin: SHOP, path: '/checkout', title: 'Checkout', sums, isCut: false },
    delivery: 'Robin Canary, 1 Sample Street, Springfield',
    text: lines.map(([label, sum]) => `${label} ${sum}`).join('\n'),
    ...more,
  };
}
/** One thing and its shipping. `price`: in euros. */
export const mug = (name = 'Blue mug', price = 14.5): RawBill =>
  billOf([
    [name, `€${price.toFixed(2)}`],
    ['Shipping', '€3.90'],
    ['Total', `€${(price + 3.9).toFixed(2)}`],
  ]);

export const LINK = 'https://buy.stripe.com';
export const LINK_PATH = '/test_cN25nr0iZ7bUa7meUY';
/** The same behind a payment link: a page of the service, which names the seller. */
export const linked = (payee = 'Mug Studio', origin = LINK): RawBill => ({
  ...{ ...mug(), origin, path: LINK_PATH, title: 'Checkout' },
  text: `Pay ${payee}\n${mug().text}`,
});

/** The last page of a shop, which the test plays: nothing of a Chrome is here. */
export class PlayedShop implements Till {
  now: Reading = {
    ...{ page: mug(), buttons: ['Place order'], boxes: [] },
    fields: { parts: ['number', 'expiry', 'code'], isNamed: true },
  };
  answers: Paid = { state: 'paid', ref: 'A-10294' };
  /** What was typed, of each payment. */
  readonly typed: Record<string, string>[] = [];
  presses = 0;
  /** Runs when the card is in the page, before the button. */
  filled: () => void = () => undefined;
  /** Runs after the press, before the shop answers. */
  pressed: () => Promise<void> = () => Promise.resolve();

  /** With which connection the bot is signed in, and what its page of orders has. */
  account: string | null = null;
  list: OrdersPage = { why: 'none' };
  accountIn(): string | null {
    return this.account;
  }
  orders(): Promise<OrdersPage> {
    return Promise.resolve(this.list);
  }

  read(): Promise<Reading> {
    return Promise.resolve(structuredClone(this.now));
  }
  async pay(o: PayOrder): Promise<Paid> {
    o.same(await this.read());
    const card = Object.fromEntries(await o.open(['number', 'expiry', 'code']));
    o.same(await this.read());
    this.typed.push(card);
    o.filled();
    this.filled();
    o.same(await this.read());
    o.sending();
    this.presses += 1;
    await this.pressed();
    return this.answers;
  }
}

export const buys = (more: JsonObject = {}): Turn => ({
  events: [
    { tool_call: { name: 'buy', args: { op: 'checkout', tab: 'tab_1', ...more } } },
    { stop: 'tool_calls' },
  ],
});

export interface PayLab extends UseLab {
  shop: PlayedShop;
  /** Keeps the card, and gives its item. */
  keepCard(expiry?: string, number?: string): Promise<string>;
  /** "Always" at this shop, with these sums in cents. */
  always(item: string, limit?: { perPurchase?: number; perMonth?: number }): Promise<void>;
  /** The approval cards that wait. */
  waiting(): number;
  purchases(): Record<string, unknown>[];
}
/** The whole daemon with a vault, and a shop in its browser. */
export async function payLab(
  t: TestContext,
  turns: Parameters<typeof useLab>[1],
  o: {
    background?: boolean;
    isOpen?: boolean;
    vaultOpen?: boolean;
    shop?: PlayedShop;
    till?: Till;
    again?: UseLab;
  } = {},
): Promise<PayLab> {
  const shop = o.shop ?? new PlayedShop();
  const x = await useLab(t, turns, {
    isOpen: o.vaultOpen ?? true,
    background: o.background ?? false,
    checkout: { isOpen: o.isOpen ?? true, till: o.till ?? shop },
    ...(o.again === undefined ? {} : { again: o.again }),
  });
  const { d } = x;
  return {
    ...{ ...x, shop },
    async keepCard(expiry = '2031-04', number = NUMBER) {
      const { chip } = await d.phone.change('POST', '/secrets/vault', {
        item: {
          ...{ space: 'personal', kind: 'card', title: 'Travel card' },
          fields: [
            { name: 'number', value: number },
            { name: 'code', value: CODE },
            { name: 'expiry', value: expiry },
          ],
        },
      });
      return (chip as { item: string }).item;
    },
    async always(item, limit) {
      await x.owner.choose(item, 'always', {
        places: [PLACE],
        limit: { currency: 'EUR', shops: [SHOP], ...limit },
      });
    },
    waiting: () => d.rows("SELECT 1 FROM cards WHERE kind = 'approval' AND state = 'open'").length,
    purchases: () => d.rows('SELECT * FROM purchases ORDER BY rowid').map((r) => ({ ...r })),
  };
}
