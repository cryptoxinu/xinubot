import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { EMPTY, isLater } from './empty.ts';
import { makeInstallation, openInstallation, unpacked } from './installation.ts';
import { UNDONE, UNMADE, routesOf, saidWhileMade, saidWithPlan, typesOf } from './more.ts';
import { DONE, EVENTS, LATER, TYPED, UNASKED, pathsOf, whatIsSaid } from './said.ts';

const ROOT = join(import.meta.dirname, '../../..');

// What the build of today fills and says is asked of its own installation: an older one knows no table that is new. Each of
// the two makes one for itself, so that a recipe of `docs/MAINTAIN.md` can run the one that it names without all of `kept`.

test('kept.every_table: a part fills it, or there is a reason', async (t) => {
  const today = await makeInstallation(t, '0.0.1');
  const db = new DatabaseSync(unpacked(t, today).database);
  const tables = db
    .prepare(
      `SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND sql NOT LIKE '%VIRTUAL%'
         AND NOT EXISTS (SELECT 1 FROM sqlite_schema v WHERE v.sql LIKE '%VIRTUAL%'
           AND substr(sqlite_schema.name, 1, length(v.name) + 1) = v.name || '_')`,
    )
    .all()
    .map((r) => String(r['name']));
  const isEmpty = (table: string): boolean =>
    db.prepare(`SELECT 1 FROM "${table}" LIMIT 1`).get() === undefined;
  const empty = tables.filter(isEmpty);
  db.close();
  assert.deepEqual(
    empty.filter((x) => EMPTY[x] === undefined),
    [],
    'a new table needs a part in daemon/test/kept/parts',
  );
  assert.deepEqual(
    Object.keys(EMPTY).filter((x) => !empty.includes(x)),
    [],
    'these have rows now, so they need no reason',
  );
  const code = globSync('daemon/src/**/*.ts', { cwd: ROOT }).map((f) => readFileSync(join(ROOT, f), 'utf8'));
  const written = Object.keys(EMPTY).filter(
    (x) => isLater(x) && code.some((c) => new RegExp(`INSERT (OR \\w+ )?INTO ${x}\\b`).test(c)),
  );
  assert.deepEqual(written, [], 'code writes these now, so a part has to fill them');
});

test('kept.said: every answer that an app reads is there for the app of another release', async (t) => {
  const saidThen = await saidWithPlan(t);
  const today = await makeInstallation(t, '0.0.1', async (w) => {
    saidThen.push(...(await saidWhileMade(w)));
  });
  const { w } = await openInstallation(t, today);
  const said = [...(await whatIsSaid(w)), ...saidThen];
  // Each is there or has its reason, and none has a reason and is there.
  const whole = (seen: string[], reasons: Readonly<Record<string, string>>): string[] =>
    [...seen, ...Object.keys(reasons)].sort();
  assert.deepEqual(
    { routes: whole(routesOf(said), { ...UNASKED, ...UNDONE }), events: whole(typesOf(said), UNMADE) },
    { routes: [...TYPED, ...DONE].sort(), events: [...EVENTS].sort() },
    'what is new needs a call in more.ts or a part, or a reason',
  );
  for (const [route] of Object.entries(UNASKED).filter(([, why]) => why === LATER))
    await assert.rejects(w.d.phone.call('GET', route.slice('GET '.length)), `${route} is there now`);
  assert.throws(() => pathsOf('GET /tasks/{bot}', {}), /no path for GET \/tasks\/\{bot\}/);
});
