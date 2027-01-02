import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { Host } from '../../../src/host.ts';
import type { Called } from '../../../src/tools/types.ts';
import { said, words } from '../../support/core-tools.ts';
import type { AtWork } from '../../support/engine-start.ts';
import { DAY, EURO, type FakeSheet, type Typed, dayNumber } from '../../support/fake-sheets.ts';
import { type OnlineLab, onlineTools } from './online.ts';

export const ORDERS: Typed[][] = [
  ['Order', 'Day', 'Pieces', 'Price', 'Amount'],
  ['A-1', { v: dayNumber('2026-03-02'), as: DAY }, 3, { v: 2.5, as: EURO }, { v: '=C2*D2', as: EURO }],
  ['A-2', { v: dayNumber('2026-03-09'), as: DAY }, 10, { v: 0.1, as: EURO }, { v: '=C3*D3', as: EURO }],
  ['A-3', { v: dayNumber('2026-04-01'), as: DAY }, 4, { v: 12, as: EURO }, { v: '=C4*D4', as: EURO }],
];
export const ANA = { role: 'writer', kind: 'user', email: 'ana@work.example' } as const;

export interface Lab extends OnlineLab {
  s: FakeSheet;
  w: AtWork;
  source: JsonObject;
  account: OnlineLab['account'];
  /** How often a batch has gone out. */
  sent(): number;
}
/** A sheet of Sam that only they can open, by an account where bots may edit. */
export async function lab(
  t: TestContext,
  o: {
    isShared?: boolean;
    use?: 'read' | 'read_write';
    rows?: Typed[][];
    wire?: (h: Host) => void;
  } = {},
): Promise<Lab> {
  const x = await onlineTools(t, o.wire === undefined ? {} : { wire: o.wire });
  const account = x.account('google', { use: o.use ?? 'read_write' });
  const s = x.sheets.add({
    id: 'orders-2026',
    name: 'Orders 2026',
    others: o.isShared === true ? [ANA] : [],
  });
  s.page('Data', o.rows ?? ORDERS);
  return Object.assign(x, {
    ...{ s, w: await x.p.atWork({ mode: 'ask' }), source: { fileId: 'orders-2026', account } },
    sent: () => x.web.asked.filter((a) => a.method === 'POST').length,
  });
}
export const set = (...cells: [string, JsonObject | string | boolean | null][]): JsonObject => ({
  ...{ op: 'set', sheet: 'Data' },
  cells: cells.map(([ref, value]) => ({ ref, value })),
});
export const PIECES = set(['C3', { n: '12' }]);
export const done = (c: Called): JsonObject => {
  assert.equal(c.isError, false, words(c));
  assert.equal(c.wait, undefined, 'nobody was asked');
  return said(c);
};
/** The owner is asked, and says yes. */
export const allowed = async (x: Pick<Lab, 'w' | 'answer'>, c: Called): Promise<JsonObject> => {
  assert.equal(c.wait?.needs, 'approval', words(c));
  return done(await x.answer(x.w, c));
};
/**
 * As an edit was kept before anybody wrote down whether it was seen: its action counts as carried out, with a receipt that
 * says no more than that it was handed in, and nothing is left to compare the file with.
 */
export const asBefore = (x: Pick<OnlineLab, 'p'>, actionId: string): void =>
  x.p.tx((tx) => {
    tx.prepare(
      `UPDATE doc_edits SET earlier = NULL,
         online = json_remove(online, '$.isUnseen', '$.base', '$.steps', '$.suite') WHERE action_id = ?`,
    ).run([actionId]);
    const receipt = JSON.stringify({
      level: 'submitted',
      ref: { path: 'online:a/file', sha256: 'x' },
      at: 1,
    });
    tx.prepare(
      "UPDATE actions SET state = 'confirmed', state_reason = NULL, receipt = ?, receipt_level = 'submitted' WHERE id = ?",
    ).run([receipt, actionId]);
  });
export const asked = (x: Pick<Lab, 'p' | 'actionOf'>, c: Called): string => {
  assert.equal(c.wait?.needs, 'approval', words(c));
  return JSON.stringify(x.p.card(x.actionOf(c).id).body);
};
