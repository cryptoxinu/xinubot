import type { WishRecord } from '@xinu/proto';
import { dayOf, ownerZone } from '../../engine/zone.ts';
import type { IdPrefix } from '../../ids.ts';
import type { Tx } from '../../store/index.ts';
import type { Tool, Unsupported } from '../types.ts';

type Reader = Pick<Tx, 'prepare'>;
type Listed = Pick<Tool, 'name' | 'operations' | 'notYet'>;

/** Which tool was asked for what. */
export interface Asked {
  tool: string;
  operation: string;
}
/** The tools of a server that the owner has connected are named by that server, so they are all one here. */
const CONNECTOR: Asked = { tool: 'connector', operation: 'call' };

/** Both names as the daemon's own tables have them, so that no word of a call gets into a row (SEC-348). */
export function askedOf(tools: readonly Listed[], name: string, operation: string): Asked {
  const tool = tools.find((t) => t.name === name);
  return tool === undefined || !Object.hasOwn(tool.operations, operation)
    ? CONNECTOR
    : { tool: tool.name, operation };
}

/** Whether it was asked for in this conversation before. */
export const isAskedAgain = (r: Reader, threadId: string, { tool, operation }: Asked): boolean =>
  r
    .prepare('SELECT 1 AS n FROM wishes WHERE thread_id = ? AND tool = ? AND operation = ? LIMIT 1')
    .get([threadId, tool, operation]) !== undefined;

/** One more for that tool, operation and day in this conversation (rule 13). Only what is not built is a wish. */
export function noteWish(
  t: Reader,
  o: {
    threadId: string;
    asked: Asked;
    why: Pick<Unsupported, 'kind' | 'lane'>;
    now: number;
    newId: (p: IdPrefix) => string;
  },
): void {
  if (o.why.kind !== 'not_built') return;
  const day = dayOf(o.now, ownerZone(t)).name;
  t.prepare(
    `INSERT INTO wishes (id, day, kind, tool, operation, lane, count, thread_id, created_at)
     VALUES (?, ?, 'not_built', ?, ?, ?, 1, ?, ?)
     ON CONFLICT (thread_id, day, tool, operation) DO UPDATE SET count = count + 1, lane = excluded.lane`,
  ).run([
    ...[o.newId('wsh'), day, o.asked.tool, o.asked.operation, o.why.lane ?? null, o.threadId, o.now],
  ]);
}

/** What was asked for in these conversations, the most wanted first. */
export function wishesIn(
  r: Reader,
  tools: readonly Listed[],
  isShown: (threadId: string) => boolean,
): WishRecord[] {
  const rows = r
    .prepare('SELECT thread_id, tool, operation, lane, count, day FROM wishes ORDER BY day DESC, id DESC')
    .all([]);
  const all = new Map<string, WishRecord>();
  for (const row of rows) {
    if (!isShown(String(row['thread_id']))) continue;
    const [tool, operation] = [String(row['tool']), String(row['operation'])];
    const key = `${tool} ${operation}`;
    const there = all.get(key);
    if (there !== undefined) {
      all.set(key, { ...there, count: there.count + Number(row['count']) });
      continue;
    }
    const lane = row['lane'] === null ? undefined : String(row['lane']);
    const what = whatOf(tools, { tool, operation }, lane);
    all.set(key, {
      ...{ kind: 'not_built', tool, operation, count: Number(row['count']), day: String(row['day']) },
      ...(lane === undefined ? {} : { lane }),
      ...(what === undefined ? {} : { what }),
    });
  }
  return [...all.values()].sort((a, b) => b.count - a.count || (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));
}

/** The words of the table as they are now, when one row alone can be meant. */
function whatOf(
  tools: readonly Listed[],
  { tool, operation }: Asked,
  lane: string | undefined,
): string | undefined {
  const { operations = {}, notYet = {} } = tools.find((t) => t.name === tool) ?? {};
  const fixed = Object.hasOwn(operations, operation) ? operations[operation]?.notYet : undefined;
  if (fixed !== undefined) return notYet[fixed]?.what;
  const whole = new Set(Object.values(operations).flatMap((o) => o.notYet ?? []));
  const rows = Object.entries(notYet).filter(
    ([name, u]) => u.kind === 'not_built' && u.lane === lane && !whole.has(name),
  );
  return rows.length === 1 ? rows[0]?.[1].what : undefined;
}
