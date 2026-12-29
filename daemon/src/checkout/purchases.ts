import type { Reader } from '../engine/rows.ts';
import { monthOf, ownerZone } from '../engine/zone.ts';
import type { Row, Tx } from '../store/index.ts';
import type { Cart } from './cart.ts';

export type PurchaseState = 'reserved' | 'filled' | 'sent' | 'paid' | 'failed' | 'unknown' | 'released';
export interface Purchase {
  /** Of the action. */
  id: string;
  intent: string;
  cartKey: string;
  item: string;
  bot: string;
  run: string;
  root: string;
  shop: string;
  /** The connection with which the bot was signed in there. */
  account: string | null;
  cart: Cart;
  total: number;
  currency: string;
  state: PurchaseState;
  ref: string | null;
  createdAt: number;
  updatedAt: number;
}

/** Money that has gone, or may have. */
const COUNTS = "('reserved', 'filled', 'sent', 'paid', 'unknown')";

const rowOf = (r: Row): Purchase => ({
  ...{ id: String(r['id']), intent: String(r['intent']), cartKey: String(r['cart_key']) },
  ...{
    item: String(r['item_id']),
    bot: String(r['bot']),
    run: String(r['run_id']),
    root: String(r['root_id']),
  },
  account: r['account_id'] === null ? null : String(r['account_id']),
  ...{ shop: String(r['shop']), cart: JSON.parse(String(r['cart'])) as Cart },
  ...{ total: Number(r['total']), currency: String(r['currency']), state: r['state'] as PurchaseState },
  ref: r['service_ref'] === null ? null : String(r['service_ref']),
  ...{ createdAt: Number(r['created_at']), updatedAt: Number(r['updated_at']) },
});

export type NewPurchase = Omit<Purchase, 'state' | 'ref' | 'createdAt' | 'updatedAt'>;
/** Before anything is typed. False: the same purchase is there already, and nothing is written. */
export function reserve(t: Tx, p: NewPurchase, now: number): boolean {
  const { changes } = t
    .prepare(
      `INSERT INTO purchases (id, intent, cart_key, item_id, bot, run_id, root_id, shop, cart, total, currency, state,
         created_at, updated_at, account_id)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 'reserved', ?12, ?12, ?13
       WHERE NOT EXISTS (SELECT 1 FROM purchases WHERE intent = ?2 AND state NOT IN ('failed', 'released'))`,
    )
    .run([
      ...[p.id, p.intent, p.cartKey, p.item, p.bot, p.run, p.root, p.shop, JSON.stringify(p.cart)],
      ...[p.total, p.currency, now, p.account],
    ]);
  return Number(changes) > 0;
}
/** What was pressed is never taken for something that was not: from there it only ends as paid, refused or unknown. */
export function move(t: Tx, id: string, to: PurchaseState, now: number, ref?: string): boolean {
  const { changes } = t
    .prepare(
      `UPDATE purchases SET state = ?2, service_ref = ifnull(?3, service_ref), updated_at = ?4
       WHERE id = ?1 AND state NOT IN ('paid', 'failed', 'released') AND (?2 <> 'released' OR state IN ('reserved', 'filled'))`,
    )
    .run([id, to, ref ?? null, now]);
  return Number(changes) > 0;
}
export const purchaseOf = (r: Reader, id: string): Purchase | null => {
  const row = r.prepare('SELECT * FROM purchases WHERE id = ?').get([id]);
  return row === undefined ? null : rowOf(row);
};
/** The same purchase in the same work, which is not done twice. */
export const underWay = (r: Reader, intent: string): Purchase | null => {
  const row = r
    .prepare("SELECT * FROM purchases WHERE intent = ? AND state NOT IN ('failed', 'released')")
    .get([intent]);
  return row === undefined ? null : rowOf(row);
};
/** The same cart at the same shop in any other work, lately. */
export const boughtBefore = (r: Reader, cartKey: string, since: number): Purchase | null => {
  const row = r
    .prepare(
      `SELECT * FROM purchases WHERE cart_key = ? AND created_at > ? AND state IN ${COUNTS}
       ORDER BY created_at DESC LIMIT 1`,
    )
    .get([cartKey, since]);
  return row === undefined ? null : rowOf(row);
};

/** What the page of orders at that shop has of other purchases: their numbers, and whether one had the same sum then. */
export function othersAt(r: Reader, p: Purchase, apartMs: number): { others: Set<string>; hasTwin: boolean } {
  const refs = r
    .prepare('SELECT service_ref FROM purchases WHERE id <> ? AND service_ref IS NOT NULL')
    .all([p.id]);
  const twin = r
    .prepare(
      `SELECT 1 FROM purchases WHERE id <> ? AND shop = ? AND total = ? AND currency = ? AND service_ref IS NULL
         AND abs(created_at - ?) <= ? AND state IN ${COUNTS} LIMIT 1`,
    )
    .get([p.id, p.shop, p.total, p.currency, p.createdAt, apartMs]);
  return { others: new Set(refs.map((x) => String(x['service_ref']))), hasTwin: twin !== undefined };
}

/** What went from this card in the owner's month in this currency, with all that may have gone. */
export function spentInMonth(r: Reader, item: string, currency: string, now: number): number {
  const row = r
    .prepare(
      `SELECT ifnull(sum(total), 0) AS n FROM purchases
       WHERE item_id = ? AND currency = ? AND created_at >= ? AND state IN ${COUNTS}`,
    )
    .get([item, currency, monthOf(now, ownerZone(r)).from]);
  return Number(row?.['n']);
}
/** What was paid in a space since then, and what nobody knows of, for the morning card. */
export const paidSince = (r: Reader, space: string, since: number): Purchase[] =>
  r
    .prepare(
      `SELECT p.* FROM purchases p JOIN actions a ON a.id = p.id
       WHERE a.space = ? AND p.updated_at > ? AND p.state IN ('paid', 'unknown') ORDER BY p.rowid`,
    )
    .all([space, since])
    .map(rowOf);
/** At the start: what was typed and not pressed is given up, and of what was pressed nobody has heard the answer. */
export function endLeft(t: Tx, now: number, before: number): void {
  t.prepare(
    `UPDATE purchases SET state = iif(state = 'sent', 'unknown', 'released'), updated_at = ?
     WHERE state IN ('reserved', 'filled', 'sent') AND created_at <= ?`,
  ).run([now, before]);
}
