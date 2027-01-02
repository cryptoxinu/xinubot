import type { Json } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Row, Tx } from '../store/index.ts';
import { type Draft, digestOf, readDraft } from './manifest.ts';
import { reachOf } from './reach.ts';

const parsed = (x: Row, column: string): Json => JSON.parse(String(x[column])) as Json;
/** What the rest of the database and the sheet that the owner signed know it by. */
const frame = (draft: Draft): string => {
  const { system } = draft;
  return JSON.stringify([
    ...[system.slug, system.inputs, system.steps.map((s) => [s.name, s.trigger])],
    ...[(system.pages ?? []).map((p) => p.name), reachOf(draft)],
  ]);
};

/** Null: without the words it would be no system any more, or another one. */
function without(x: Row, clean: (v: Json) => Json): Draft | null {
  try {
    const was = readDraft(parsed(x, 'manifest'), parsed(x, 'files'));
    const next = readDraft(clean(parsed(x, 'manifest')), clean(parsed(x, 'files')));
    return frame(next) === frame(was) ? next : null;
  } catch (e) {
    if (e instanceof XinuError) return null;
    throw e;
  }
}

/**
 * Takes words out of the code of a version. The one in force stays, with all that was kept under it, and
 * `Systems.settle` finds it by its number and asks the owner. Any other goes: nothing runs by it.
 */
export function cleanVersion(t: Tx, x: Row, clean: (v: Json) => Json): void {
  const [bot, slug, digest] = [String(x['bot']), String(x['slug']), String(x['digest'])];
  const isInForce =
    t
      .prepare('SELECT 1 AS n FROM systems WHERE bot = ? AND slug = ? AND digest = ? AND version = ?')
      .get([bot, slug, digest, x['version'] ?? null]) !== undefined;
  const next = isInForce ? without(x, clean) : null;
  if (next === null) {
    t.prepare('DELETE FROM system_versions WHERE bot = ? AND slug = ? AND digest = ?').run([
      ...[bot, slug, digest],
    ]);
    return;
  }
  const now = digestOf(next);
  t.prepare(
    `UPDATE OR REPLACE system_versions SET digest = ?, manifest = ?, files = ?, given = ?
     WHERE bot = ? AND slug = ? AND digest = ?`,
  ).run([
    ...[now, JSON.stringify(next.system), JSON.stringify(next.files)],
    ...[JSON.stringify(clean(parsed(x, 'given'))), bot, slug, digest],
  ]);
  for (const table of ['system_runs', 'system_orders', 'system_marks', 'system_pages'])
    t.prepare(`UPDATE OR IGNORE ${table} SET digest = ? WHERE bot = ? AND slug = ? AND digest = ?`).run([
      ...[now, bot, slug, digest],
    ]);
}
