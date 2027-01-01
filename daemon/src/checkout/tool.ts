import type { JsonObject, Labels, VaultPlace, VaultUseTarget } from '@xinu/proto';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import { EffectNotApplied } from '../engine/types.ts';
import { type Reader, readRun } from '../engine/rows.ts';
import { localWhen, ownerZone } from '../engine/zone.ts';
import { Quoted, XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import type { Store } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { provably } from '../tools/files/parts.ts';
import { NONE } from '../tools/labels.ts';
import { requireGoing } from '../tools/limits.ts';
import type { ActionFacts, Tool, ToolContext, ToolResult } from '../tools/types.ts';
import { standIn } from '../vault/chip.ts';
import { type Fields, type Giver, type LentUse, targetOf } from '../vault/use/give.ts';
import { type KeptCard, cardsFor } from '../vault/use/items.ts';
import type { AddressRecord } from '../web/address-record.ts';
import { type Cart, type Shown, type Unreadable, billText, cartKey, cartOf, totalText } from './cart.ts';
import { type CardPart, type NoFields, serviceOfPage } from './fields.ts';
import { shopsOf, whyAsked, whyOnce } from './limits.ts';
import { type LookupParts, type MailToRead, lookupPurchase } from './lookup.ts';
import { PAY, TOOL } from './names.ts';
import { type Purchase, boughtBefore, move, reserve, underWay } from './purchases.ts';
import type { Paid, Reading, Till } from './till.ts';

/** Ten minutes of it are for the question of a bank. */
const TIMEOUT_MS = 15 * 60_000;
/** The same cart within a day could be a mistake, so the owner is asked and told. */
const AGAIN_MS = 24 * 60 * 60_000;

export interface BuyParts {
  clock: Clock;
  store: () => Store;
  log: () => Logger;
  till: Till;
  giver: () => Giver;
  addresses: () => Pick<AddressRecord, 'facts'>;
  mail: () => MailToRead | null;
  isOpen: () => boolean;
}
interface BuyArgs {
  tab: string;
  card?: string;
  button?: string;
}
/** A purchase as the page asks for it now, with everything that the owner signs of it. */
interface Planned {
  reading: Reading;
  button: string;
  card: KeptCard;
  cart: Cart;
  key: string;
  /** The digest of this work, the shop and the cart: it is paid once. */
  intent: string;
  payload: Uint8Array;
  target: VaultUseTarget;
  /** The card's limits cover it. The policy separately checks the order. */
  isCovered: boolean;
  isOnly: boolean;
}

/** Pays at the shop whose last page is open, with a card that the owner keeps and the bot never sees (L83, R-706). */
export function buyTool(p: BuyParts): Tool {
  const looked: LookupParts['looked'] = new Map();
  async function plan(args: BuyArgs, ctx: ToolContext): Promise<Planned> {
    if (!p.isOpen()) throw new XinuError('unsupported', 'bots cannot pay in this build yet');
    const reading = await p.till.read({ runId: ctx.runId, tab: args.tab, signal: ctx.signal });
    requireOneSeller(reading);
    const button = buttonOf(reading, args.button);
    const cart = cartIn(reading, button);
    const parts = partsOf(reading);
    const kept = p.store().readTx((r) => cardsFor(r, readRun(r, ctx.runId)));
    const card = cardOf(kept, args.card, cart.shop);
    const fields = vaultFields(parts);
    for (const f of fields)
      if (!card.fields.includes(f))
        throw new XinuError(
          'invalid_argument',
          `the page asks for ${WORDS[f] ?? f}, and the vault does not have it for this card: ask the owner to add it there`,
        );
    return p.store().readTx((r) => {
      const { rootId } = readRun(r, ctx.runId);
      const key = cartKey(cart);
      const intent = sha256Hex(canonicalJson({ root: rootId, shop: cart.shop, cart: key }));
      const there = underWay(r, intent);
      if (there !== null && there.id !== ctx.key) throw notTwice(there);
      const now = p.clock.now();
      const before = boughtBefore(r, key, now - AGAIN_MS);
      const toPay = { card, cart, isAgain: before !== null };
      const why = whyAsked(r, toPay, now);
      const shown: Shown = {
        ...{ cart, button, boxes: reading.boxes },
        card: standIn('card', card.title, card.hint).replace(/^\[vault: |\]$/g, ''),
        before: before === null ? null : beforeText(r, before),
        why: card.choice === 'always' ? why : null,
      };
      const place: VaultPlace = { kind: 'site', origin: cart.shop };
      return {
        ...{ reading, button, card, cart, key, intent, isCovered: why === null },
        isOnly: kept.length === 1 || kept.filter((k) => shopsOf(k).includes(cart.shop)).length === 1,
        payload: new TextEncoder().encode(billText(shown)),
        target: {
          ...{ item: card.item, version: card.version, fields, place },
          payment: {
            // Bind the page and method to approval. A change to either does not make this a new purchase.
            intent: sha256Hex(
              canonicalJson({ intent, path: reading.page.path, method: cart.method ?? null }),
            ),
            total: cart.total,
            currency: cart.currency,
            ...(whyOnce(toPay) === null ? {} : { once: true }),
          },
        },
      };
    });
  }

  async function pay(args: BuyArgs, ctx: ToolContext): Promise<ToolResult> {
    const { key: id, approved } = ctx;
    if (id === undefined || approved === undefined)
      throw new XinuError('needs_approval', 'the owner is asked for this purchase');
    const planned = await plan(args, ctx);
    // The page, the card and the choice are what they were when this was allowed, to the letter.
    if (
      Buffer.compare(approved.payload, planned.payload) !== 0 ||
      canonicalJson(approved.target) !== canonicalJson(statedOf(planned.target))
    )
      throw changed();
    const { card, cart, key, intent, target, button, reading } = planned;
    const run = p.store().readTx((r) => readRun(r, ctx.runId));
    const isReserved = p.store().tx((t) =>
      reserve(
        t,
        {
          ...{ id, intent, cartKey: key, item: card.item, bot: run.bot, run: run.id, root: run.rootId },
          ...{ shop: cart.shop, cart, total: cart.total, currency: cart.currency },
          account: p.till.accountIn({ runId: ctx.runId, tab: args.tab }),
        },
        p.clock.now(),
      ),
    );
    if (!isReserved)
      throw new XinuError('conflict', 'this purchase is under way already. Nothing more was paid');
    const go = (to: Purchase['state'], ref?: string): boolean =>
      p.store().tx((t) => move(t, id, to, p.clock.now(), ref));

    const isAlways = planned.isCovered;
    const use: LentUse = {
      ...{ item: card.item, version: card.version, kind: card.kind, title: card.title, hint: card.hint },
      ...{
        fields: target.fields,
        place: target.place,
        envelope: card.envelope,
        hostWrap: card.hostWrap,
        isAlways,
      },
    };
    const parts = partsOf(reading);
    let isFirst = true;
    const same = (now: Reading): void => {
      const next = cartIn(now, button);
      const isPage =
        now.page.path === reading.page.path &&
        now.buttons.includes(button) &&
        isEqual(asCompared(next), asCompared(cart));
      // Boxes lose their tick and fields are filled in, so only the first look is compared to the letter.
      const isWhole = isEqual(partsOf(now), parts) && (!isFirst || isEqual(now.boxes, reading.boxes));
      isFirst = false;
      if (!isPage || !isWhole) throw changed();
      requireGoing(ctx);
    };
    try {
      const result = await p.giver().lend(
        {
          ...{ use, payload: approved.payload },
          now(r, of) {
            if (!p.isOpen()) return null;
            const kept = cardsFor(r, of).find((k) => k.item === card.item && k.version === card.version);
            if (kept === undefined) return null;
            const toPay = { card: kept, cart, isAgain: false };
            return { isAlways: isAlways && whyAsked(r, toPay, p.clock.now(), cart.total) === null };
          },
          async work(open, sending) {
            const paid = await p.till.pay({
              ...{
                runId: ctx.runId,
                tab: args.tab,
                button,
                same,
                signal: AbortSignal.any([ctx.signal, ctx.stopping]),
              },
              open: async (): Promise<Fields> => open(),
              filled: () => void go('filled'),
              sending() {
                requireGoing(ctx);
                // From here on it may be paid, whatever happens. A row that somebody has given up is not pressed.
                if (!go('sent')) throw new EffectNotApplied();
                sending();
              },
            });
            return told(paid, planned, ctx);
          },
        },
        ctx,
      );
      return result;
    } catch (e) {
      const isUnknown = e instanceof XinuError && e.code === 'outcome_unknown';
      if (isUnknown || !go('released')) go('unknown');
      throw e;
    }
  }

  /** What the bot hears of it, and what the owner finds in the chat. */
  async function told(paid: Paid, { cart, button }: Planned, ctx: ToolContext): Promise<ToolResult> {
    const id = ctx.key ?? '';
    const facts = { shop: cart.shop, total: totalText(cart) };
    const labels: Labels = { ...NONE, untrusted: true, private: true, privateSources: ['vault'] };
    const now = p.clock.now();
    if (paid.state === 'unknown') throw nobodyKnows(cart, button);
    if (paid.state === 'failed') {
      p.store().tx((t) => move(t, id, 'failed', now));
      const note =
        'the shop said that the card was not accepted. Nothing was paid. Ask the owner to check the card and start a new order';
      return {
        content: [{ type: 'text', text: JSON.stringify({ ...facts, state: 'not_paid', note }) }],
        ...{ origin: 'untrusted', labels, isError: true, applied: false },
      };
    }
    // First of all, and by itself: the money is gone, whatever goes wrong after this.
    p.store().tx((t) => move(t, id, 'paid', now, paid.ref));
    const hasPicture = await keepPicture(paid, cart, labels, ctx).catch((e: unknown) => {
      p.log().error('checkout.receipt', e);
      return false;
    });
    const { ref } = paid;
    return ctx.commit(() => {
      const note = `paid once${hasPicture ? '; the owner has the page of the shop that says so in this chat' : ''}`;
      const said = { ...facts, state: 'paid', ...(ref === undefined ? {} : { order: ref }), note };
      return {
        content: [{ type: 'text', text: JSON.stringify(said) }],
        ...{ origin: 'untrusted', labels },
        receipt: {
          level: 'read_back',
          ref: { shop: cart.shop, total: totalText(cart), ...(ref === undefined ? {} : { order: ref }) },
          at: now,
        },
      };
    });
  }
  async function keepPicture(paid: Paid, cart: Cart, labels: Labels, ctx: ToolContext): Promise<boolean> {
    if (paid.picture === undefined) return false;
    const { bytes, mediaType } = paid.picture;
    const { sha256: blob } = await ctx.blobs.put(once(bytes), {
      ...{ mediaType, origin: 'untrusted', labels: unionLabels(labels, { ...NONE, spaces: [ctx.space] }) },
      maxBytes: bytes.length,
    });
    const kind = mediaType.split('/')[1] ?? 'png';
    ctx.cards.create('file', { blob, name: `Receipt from ${hostOf(cart)}.${kind}` }, labels);
    return true;
  }

  return {
    name: TOOL,
    description:
      'Pay at a shop with a card that the owner keeps in the vault; you never see it. Fill the cart and the address with `browser` first, up to the last page, where the card is asked for and the button orders. Then call this with that `tab`: it reads the bill, types the card and presses the button once. The owner sees the sum before, unless their order and the limits of their card cover it. After "nobody knows" it may be paid already: tell the owner, and pay again only when they say so.',
    localSummary: 'Pay at a shop with a card that the owner keeps in the vault.',
    load: 'deferred',
    isOffered: p.isOpen,
    operations: {
      [PAY]: {
        effect: 'external_effect',
        deletes: false,
        labels: { readsPrivate: true, returnsUntrusted: true },
        timeoutMs: TIMEOUT_MS,
        schema: {
          type: 'object',
          properties: {
            tab: { type: 'string', maxLength: 128 },
            card: { type: 'string', maxLength: 128, description: 'Only when there are several: its item.' },
            button: {
              ...{ type: 'string', maxLength: 200 },
              description: 'Only when several buttons order: the words on the one to press.',
            },
          },
          required: ['tab'],
          additionalProperties: false,
        },
      },
    },
    summary: () => 'Paying at a shop',
    async facts(_op, args, ctx): Promise<ActionFacts> {
      const { cart, payload, target, isCovered, isOnly, card, reading } = await plan(args as BuyArgs, ctx);
      const { shop } = cart;
      return {
        ...{ subject: null, account: null, machine: 'host', payload, target: statedOf(target) },
        address: await p.addresses().facts(ctx.threadId, shop + reading.page.path),
        sink: { kind: 'other', names: hostOf(cart) },
        reach: 'money',
        pays: {
          names: cart.items.map((i) => i.name),
          quantities: cart.items.map((i) => i.quantity),
          minor: cart.total,
          currency: cart.currency,
        },
        kept: { savedFor: shopsOf(card).includes(shop) ? shop : '', at: shop, isOnly, isFilled: true },
        risks: ['purchase', ...(isCovered ? [] : (['credential_release'] as const))],
      };
    },
    // Only with a proof that nothing was pressed does it say so.
    run: (_op, args, ctx) => provably(ctx, () => pay(args as BuyArgs, ctx)),
    comesLate: true,
    about: 'your order at the shop',
    lookup: (_op, action) =>
      p.isOpen()
        ? lookupPurchase({ ...p, looked }, action)
        : Promise.resolve({
            state: 'unsure' as const,
            text: 'Checkout is off. Check the shop or your card before buying again.',
            no: 'not_done' as const,
          }),
  };
}

// -- What the page says, or why nobody can pay there

const HAND_OVER = 'The owner can finish it in the browser themselves';
const NOT_READ: Readonly<Record<Unreadable, string>> = {
  page: 'this page could not be read whole, so nobody can say what it charges',
  total:
    'no plain total stands on this page. Go on to the last page, where the total and the button to order are',
  two_totals: 'this page names more than one total, so nobody can say what it charges',
  button: 'the button names another sum than the page',
  items: 'the page does not say in plain lines what is bought. Look for a summary of the order and open it',
};
const NO_FIELDS: Readonly<Record<NoFields, string>> = {
  none: 'the page asks for no card here. Choose to pay by card, or go on to the page that asks for one',
  other_frame: `the card is asked for in a part of the page that belongs to a service that this build does not know, so it is not typed there. ${HAND_OVER}`,
  two: `the page asks for more than one card, so nobody can say which fields count. ${HAND_OVER}`,
  closed: `the fields for the card cannot be read. ${HAND_OVER}`,
  incomplete: `not all fields for the card stand on this page. ${HAND_OVER}`,
};
const WORDS: Readonly<Record<string, string>> = {
  ...{
    number: 'the number of the card',
    code: 'the security code',
    expiry: 'the date until which the card is valid',
  },
};

/**
 * On a page that all sellers of a payment service share, nothing proves whose account gets the money: its words are the
 * seller's own, and the service can send it on to somebody else. So no card goes there, whatever the owner has signed.
 */
function requireOneSeller({ page }: Reading): void {
  const service = serviceOfPage(page.origin);
  if (service !== null)
    throw new XinuError(
      'invalid_argument',
      `this page belongs to ${service}, which takes payments for many sellers, and nothing on it proves who gets the money. So no card is typed there. ${HAND_OVER}. Nothing was paid`,
    );
}
function buttonOf({ buttons }: Reading, asked: string | undefined): string {
  const [only, ...more] = asked === undefined ? buttons : buttons.filter((b) => b === asked.trim());
  if (only !== undefined && more.length === 0) return only;
  if (buttons.length === 0)
    throw new XinuError(
      'invalid_argument',
      'no button on this page orders or pays. Go on to the last page of the shop',
    );
  // They are words of the page.
  throw new Quoted(
    new XinuError(
      'invalid_argument',
      `give \`button\` as one of these: ${JSON.stringify(buttons.slice(0, 8))}`,
    ),
  );
}
function cartIn(reading: Reading, button: string): Cart {
  if (reading.page.requiresNewCard)
    throw new XinuError(
      'invalid_argument',
      'Ask the owner to choose New card in the shop before continuing. Nothing was paid',
    );
  const cart = cartOf(reading.page, button);
  if ('unreadable' in cart)
    throw new XinuError('invalid_argument', `${NOT_READ[cart.unreadable]}. Nothing was paid`);
  return cart;
}
function partsOf({ fields }: Reading): CardPart[] {
  if ('why' in fields) throw new XinuError('invalid_argument', `${NO_FIELDS[fields.why]}. Nothing was paid`);
  if (!fields.isNamed)
    throw new XinuError(
      'invalid_argument',
      'the page asks for the name on the card: type it into that field with `browser` first. Nothing was paid',
    );
  return fields.parts;
}
/** The names that the vault has for them. */
const vaultFields = (parts: readonly CardPart[]): string[] => {
  const of: Readonly<Record<CardPart, string | null>> = {
    ...{ number: 'number', code: 'code', name: null },
    ...{ expiry: 'expiry', month: 'expiry', year: 'expiry' },
  };
  return [...new Set(parts.flatMap((x) => of[x] ?? []))].sort();
};
function cardOf(kept: readonly KeptCard[], asked: string | undefined, shop: string): KeptCard {
  if (kept.length === 0)
    throw new XinuError(
      'not_found',
      'the vault has no card that you may use. The owner can add one there, and nobody writes a card into a chat',
    );
  const atShop = kept.filter((k) => shopsOf(k).includes(shop));
  const [only, ...more] =
    asked !== undefined ? kept.filter((k) => k.item === asked) : atShop.length === 1 ? atShop : kept;
  if (only !== undefined && more.length === 0) return only;
  const all = kept.map((k) => ({ card: k.item, is: standIn('card', k.title, k.hint) }));
  throw new Quoted(
    new XinuError(
      'invalid_argument',
      `there are several cards: give \`card\`, as the owner wants: ${JSON.stringify(all)}`,
    ),
    { ...NONE, private: true, privateSources: ['vault'] },
  );
}

// -- The words

const hostOf = ({ shop }: Pick<Cart, 'shop'>): string => URL.parse(shop)?.host ?? shop;
function beforeText(r: Reader, { state, createdAt }: Purchase): string {
  const when = localWhen(createdAt, ownerZone(r));
  return state === 'paid'
    ? `The same was bought there already, on ${when}.`
    : `The same may have been bought there already, on ${when}.`;
}
const changed = (): XinuError =>
  new XinuError(
    'conflict',
    'the page or the card is not what it was when this was allowed. Nothing was paid: look at the page, then call this again',
  );
function notTwice({ state, ref }: Purchase): XinuError {
  if (state === 'failed')
    return new XinuError(
      'conflict',
      'This payment was refused. Ask the owner to check the card and start a new order.',
    );
  if (state === 'paid')
    return new XinuError(
      'conflict',
      `this was paid already${ref === null ? '' : `, order ${ref}`}. It is not paid twice`,
    );
  return new XinuError(
    'conflict',
    state === 'unknown'
      ? 'nobody knows whether this was paid. It is not paid again before the owner says so'
      : 'this purchase is under way already',
  );
}
const nobodyKnows = (cart: Cart, button: string): XinuError => {
  const because = `The order for ${totalText(cart)} was sent to ${hostOf(cart)} and no clear answer came. Look at the shop or at your card before it is bought again.`;
  return new XinuError(
    'outcome_unknown',
    `the button ${JSON.stringify(button)} was pressed and nobody knows whether it was paid. Do not pay again: tell the owner`,
    { because },
  );
};

/** The target as it is signed. */
const statedOf = ({ payment, ...use }: VaultUseTarget): JsonObject => ({
  ...targetOf(use),
  ...(payment === undefined ? {} : { payment: { ...payment } }),
});
const isEqual = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
/** A title can change while a page works, and buys nothing. */
const asCompared = (cart: Cart): Cart => ({ ...cart, title: '' });
// eslint-disable-next-line @typescript-eslint/require-await
async function* once(data: Uint8Array): AsyncGenerator<Uint8Array> {
  yield data;
}
