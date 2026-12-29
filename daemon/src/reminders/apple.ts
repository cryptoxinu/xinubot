import type { DayReport, DayList, DayItem, DayEdit, Json, JsonObject, TodayRow } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import type { Reader } from '../engine/rows.ts';
import { EffectNotApplied } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import type { Tx, Store } from '../store/index.ts';
import { facts, wordsOnly } from '../tools/files/parts.ts';
import { requireGoing } from '../tools/limits.ts';
import type { Tool } from '../tools/types.ts';

/** The owner picks the lists on one Mac. No text of a bot or a service can add a list. */
export const DAY_LINK = { lists: false, maps: false, regions: false };
interface Snapshot {
  appliedKeys?: string[];
  lists: DayList[];
  items: DayItem[];
  defaultList?: string;
  error?: string;
}
interface Mirror extends Snapshot {
  device: string;
  pending: DayEdit[];
  at: number;
}
export function mirror(r: Reader): Mirror | null {
  if (!DAY_LINK.lists) return null;
  const row = r
    .prepare(
      `SELECT l.* FROM apple_lists l JOIN devices d ON d.id=l.device_id
 WHERE d.kind='mac' AND d.state='enrolled' AND d.is_owners=1 ORDER BY l.created_at DESC LIMIT 1`,
    )
    .get([]);
  if (!row) return null;
  return {
    ...(JSON.parse(String(row['snapshot'])) as Snapshot),
    device: String(row['device_id']),
    pending: JSON.parse(String(row['pending'])) as DayEdit[],
    at: Number(row['created_at']),
  };
}
const fault = (message: string): never => {
  throw new XinuError('conflict', message);
};
export function syncLists(t: Tx, device: string, body: DayReport, now: number): DayEdit[] {
  if (!DAY_LINK.lists) return [];
  const was = mirror(t);
  if (was && was.device !== device) return [];
  const { lists, items, defaultList, applied, error } = body;
  if (!lists || !items) return [];
  if (!lists.length) {
    t.prepare('DELETE FROM apple_lists WHERE device_id=?').run([device]);
    return [];
  }
  const ids = new Set(lists.map((x) => x.id));
  if (
    ids.has('') ||
    ids.size !== lists.length ||
    items.some((x) => !ids.has(x.list) || !x.id) ||
    new Set(items.map((x) => x.id)).size !== items.length ||
    (defaultList !== undefined && !ids.has(defaultList))
  )
    return fault('Refresh the selected lists on your Mac.');
  if (applied && was?.pending.some((x) => x.key === applied) && was.pending[0]?.key !== applied)
    return fault('Refresh the selected lists on your Mac.');
  const pending = (was?.pending ?? []).filter((x) => x.key !== applied && ids.has(x.list));
  const message = error ?? (applied ? undefined : was?.error);
  const appliedKeys = was?.appliedKeys ?? [];
  const snapshot = {
    appliedKeys:
      applied && was?.pending[0]?.key === applied ? [...appliedKeys, applied].slice(-256) : appliedKeys,
    lists,
    items,
    ...(defaultList ? { defaultList } : {}),
    ...(message ? { error: message } : {}),
  };
  const clean = t.cleanJson(snapshot as unknown as Json, null);
  t.prepare('INSERT OR REPLACE INTO apple_lists(device_id,snapshot,pending,created_at) VALUES(?,?,?,?)').run([
    device,
    JSON.stringify(clean),
    JSON.stringify(pending),
    now,
  ]);
  return pending.slice(0, 1);
}
export function appleRows(r: Reader, space: string, now: number): TodayRow[] {
  const m = space === 'personal' ? mirror(r) : null;
  if (!m) return [];
  const age = Math.max(0, Math.floor((now - m.at) / 60000));
  const rows = m.items
    .toSorted((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity))
    .slice(0, 12)
    .map((x): TodayRow => ({
      id: 'apple:' + sha256Hex(x.id).slice(0, 24),
      kind: 'apple',
      title: x.title.slice(0, 80),
      private: true,
      why:
        'Apple Reminders · ' +
        (m.lists.find((l) => l.id === x.list)?.title.slice(0, 140) ?? '') +
        ' · ' +
        (age ? String(age) + ' min ago' : 'just now'),
      ...(x.at === undefined ? {} : { at: x.at }),
      actions: [],
      more: [],
    }));
  if (m.error)
    rows.unshift({
      id: 'apple:error',
      kind: 'apple',
      title: m.error.slice(0, 80),
      private: true,
      actions: [],
      more: [],
    });
  return rows;
}
interface Request {
  id?: string;
  title?: string;
  at?: number;
  list?: string;
  done?: boolean;
}
const need = (r: Reader, space: string) =>
  space === 'personal'
    ? (mirror(r) ?? fault('Select your lists in Today on your Mac.'))
    : fault('Apple Reminders is in your personal space.');
export function targetFor(m: Mirror, op: string, args: Request): JsonObject {
  const existing =
    op === 'update'
      ? (m.items.find((x) => x.id === args.id) ?? fault('Which item in Apple Reminders?'))
      : undefined;
  const lists = m.lists.filter((x) =>
    args.list === undefined
      ? x.id === (existing?.list ?? m.defaultList)
      : x.id === args.list || x.title.toLowerCase() === args.list.trim().toLowerCase(),
  );
  const [list] = lists;
  if (!list || lists.length !== 1) return fault('Which list in Apple Reminders? Use the list id.');
  if (args.title !== undefined && !args.title.trim()) return fault('What should the reminder say?');
  const edit = {
    list: list.id,
    ...(existing ? { id: existing.id, stamp: existing.stamp } : {}),
    ...(args.title ? { title: args.title } : {}),
    ...(args.at === undefined ? {} : { at: args.at }),
    ...(args.done === undefined ? {} : { done: args.done }),
  };
  return { device: m.device, listName: list.title, previous: existing?.title ?? null, edit };
}
export function queue(t: Tx, space: string, target: JsonObject, key: string): void {
  const m = need(t, space);
  if (m.pending.some((x) => x.key === key) || m.appliedKeys?.includes(key)) return;
  const edit = target['edit'] as unknown as DayEdit;
  if (
    m.device !== target['device'] ||
    !m.lists.some((x) => x.id === edit.list && x.title === target['listName']) ||
    (edit.id &&
      !m.items.some((x) => x.id === edit.id && x.stamp === edit.stamp && x.title === target['previous']))
  )
    throw new EffectNotApplied('The list changed. Look at it again.');
  // Two orders can ask for the same thing. Only a replay of this operation is the same order.
  t.prepare('UPDATE apple_lists SET pending=? WHERE device_id=?').run([
    JSON.stringify([...m.pending, { ...edit, key }]),
    m.device,
  ]);
}
const text = { type: 'string', minLength: 1, maxLength: 256 };
const fields = {
  list: text,
  title: { ...text, maxLength: 500 },
  at: { type: 'integer', minimum: 1, maximum: 8640000000000000 },
};
const schema = (properties: JsonObject, required: string[]) => ({
  type: 'object',
  additionalProperties: false,
  properties,
  required,
});
export function appleTool(store: () => Store): Tool {
  return {
    name: 'reminders',
    load: 'deferred',
    localSummary: 'Read, add, move or finish items on the owner’s selected Apple Reminders lists.',
    isOffered: () => DAY_LINK.lists,
    description:
      'Apple Reminders on the owner’s Mac. For shopping lists and selected Apple lists use this alone. List first for names and ids. Create adds one item. Update by item id to rename, move to a selected list, change the due date (at, milliseconds since epoch) or complete (done true). Only Apple alerts.',
    operations: {
      list: { effect: 'read', labels: 'per_result', schema: schema({}, []) },
      create: { effect: 'external_effect', labels: 'per_result', schema: schema(fields, ['title']) },
      update: {
        effect: 'external_effect',
        labels: 'per_result',
        schema: schema({ ...fields, id: text, done: { type: 'boolean' } }, ['id']),
      },
    },
    facts(op, args, ctx) {
      if (op === 'list') return Promise.resolve(wordsOnly(args));
      const target = store().readTx((r) => targetFor(need(r, ctx.space), op, args as Request));
      return Promise.resolve({ ...wordsOnly(target), target, reach: 'others' });
    },
    run(op, _args, ctx) {
      const labels = { private: true, spaces: [ctx.space], untrusted: true, privateSources: [] };
      if (op === 'list') {
        const { lists, items, at, error, defaultList, pending } = store().readTx((r) => need(r, ctx.space));
        return Promise.resolve({
          origin: 'untrusted',
          labels,
          content: facts({
            lists,
            items,
            at,
            error,
            defaultList,
            pending: pending.length,
          } as unknown as Json),
        });
      }
      const { key, approved } = ctx;
      if (!key || !approved || !DAY_LINK.lists) throw new EffectNotApplied();
      requireGoing(ctx);
      store().tx((t) => queue(t, ctx.space, approved.target, key));
      return Promise.resolve({
        origin: 'system',
        labels,
        content: facts({
          status: 'queued',
          list: approved.target['listName'] ?? '',
          message: 'Your Mac will apply this in Apple Reminders at its next sync.',
        }),
      });
    },
  };
}
