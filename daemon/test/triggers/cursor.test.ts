import assert from 'node:assert/strict';
import { test } from 'node:test';
import { watchFaults } from '../../src/engine/fault.ts';
import type { Trigger } from '../../src/scheduler/automation.ts';
import type { SourceName } from '../../src/scheduler/triggers/port.ts';
import { MINUTE } from '../support/scheduler-lab.ts';
import { rest } from '../support/engine-start.ts';
import {
  ACCOUNTS,
  Feed,
  type TriggersLab,
  byMail,
  dieAt,
  triggersLab,
  watchPoints,
  watches,
} from '../support/triggers-lab.ts';
import { finished } from '../support/finished-run.ts';

const KILLS = 100;
/** So many of the points of the watcher and the scheduler one round comes by. */
const POINTS = 40;
const isNear = (point: string): boolean => /_watch_|_occ_/.test(point);

test('cursor.one_transaction: a hundred kills, and of every kind of source each thing starts its work once', async (t) => {
  t.after(() => watchFaults(null));
  const kinds: Record<string, { name: SourceName; trigger: Trigger; feed: Feed }> = {
    message: { name: 'message:mail', trigger: byMail, feed: new Feed() },
    calendar: {
      ...{ name: 'calendar:calendar', feed: new Feed() },
      trigger: { kind: 'calendar', account: ACCOUNTS.calendar, before: true, offset: 10 },
    },
    tracker: {
      ...{ name: 'tracker', feed: new Feed() },
      trigger: { kind: 'tracker', space: 'personal', collection: 'cars', when: { op: 'updated' } },
    },
    registered: {
      ...{ name: 'registered:places', feed: new Feed() },
      trigger: {
        ...{ kind: 'event_source', extract: { type: 'text' }, state: 'changed', cooldown: 0 },
        source: { type: 'registered', name: 'places', params: {} },
      },
    },
  };
  const all = Object.entries(kinds);
  const lab: TriggersLab = await triggersLab(t, Object.fromEntries(all.map(([, k]) => [k.name, k.feed])));
  await lab.putBots('ada');
  for (const [slug, k] of all) await lab.make(watches(slug, k.trigger));
  await lab.make(watches('bot', { kind: 'bot', bot: 'ada', event: 'run_succeeded' }));

  const wanted = new Map<string, string[]>([
    ...all.map(([slug]): [string, string[]] => [slug, []]),
    ['bot', []],
  ]);
  let n = 0;
  /** Something happens at each of them. */
  const comes = (): void => {
    for (const [slug, { feed }] of all) {
      const key = `x:${++n}`;
      feed.add(key);
      wanted.get(slug)?.push(key);
    }
    wanted.get('bot')?.push(`b:${lab.b.tx((x) => finished(lab.b.newId, x, { bot: 'ada' }))}:run_succeeded`);
  };
  const places = new Map<string, number>();
  let kills = 0;
  for (let round = 0; kills < KILLS; round++) {
    assert.ok(round < 3 * KILLS, 'it dies whenever something comes');
    comes();
    const death = dieAt(lab, 1 + ((round * 7) % POINTS), isNear);
    for (let i = 0; i < 3 && death.where() === null; i++) await lab.pass(6 * MINUTE).catch(() => undefined);
    const where = death.where();
    watchFaults(null);
    if (where === null) continue;
    kills += 1;
    places.set(where, (places.get(where) ?? 0) + 1);
    await lab.b.crash();
  }
  await lab.pass(30 * MINUTE, MINUTE);
  await rest();
  assert.deepEqual(
    watchPoints().filter((p) => !places.has(p)),
    [],
    `it died at each point of the watcher: ${JSON.stringify([...places])}`,
  );
  for (const [slug, keys] of wanted) {
    const rows = lab.all(slug);
    assert.deepEqual(
      rows.map((o) => o.key).sort(),
      [...keys].sort(),
      `${slug}: none is lost and none doubled`,
    );
    assert.deepEqual(
      rows.filter((o) => !['nothing_to_do', 'coalesced'].includes(o.state)).map((o) => [o.state, o.reason]),
      [],
      `${slug}: each was worked on`,
    );
  }
});
