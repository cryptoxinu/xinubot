import assert from 'node:assert/strict';
import type { JsonObject, UpcomingFiring } from '@xinu/proto';
import { automationApp } from '../../support/automation-app.ts';
import type { Part, World } from '../part.ts';

const TEXT = 'Look at the boiler';
const RESTS = 'Turn the compost';
const DAY = 24 * 60 * 60_000;
const day = (w: World, days: number): string =>
  new Date(w.d.host.clock.now() + days * DAY).toISOString().slice(0, 10);

/** What the two say of themselves, and what a phone would hold of them. */
async function seen({ d }: World, rests: string): Promise<JsonObject> {
  const app = automationApp(d.phone);
  const upcoming = await app.upcoming();
  const held = upcoming.filter((f) => f.text === TEXT);
  const first = held.find((f) => f.nags === undefined);
  const told = ({ firingId, at, nags }: UpcomingFiring): JsonObject => ({ firingId, at, nags: nags ?? null });
  return {
    rests,
    // No list shows a paused reminder, so only its row says that it is still there and can go on.
    state: d
      .rows(
        "SELECT enabled, json_extract(holds, '$[0].cause') AS cause FROM automations WHERE slug = ?",
        rests,
      )
      .map(({ enabled, cause }) => [Number(enabled), String(cause)]),
    resting: upcoming.filter((f) => f.text === RESTS).length,
    first: first === undefined ? null : told(first),
    again: held.filter((f) => f.nags === first?.firingId).map(told),
  };
}

/** A reminder that says it again until it is done, with days left out and a last day, and one that is paused. */
export const reminders: Part = {
  ...{ name: 'reminders', letter: 'e' },
  async put(w) {
    const { d } = w;
    const app = automationApp(d.phone);
    await app.remind({
      ...{ text: TEXT, every: 'day', at: '09:00', last: d.host.clock.now() + 9 * DAY },
      ...{ nag: { everyMinutes: 60, mostADay: 3 }, except: [`${day(w, 0)}/${day(w, 3)}`] },
    });
    const { slug } = await app.remind({ text: RESTS, every: 'day', at: '10:00' });
    await app.reminder(slug, { state: 'change', change: { pause: {} } });
    const found = await seen(w, slug);
    assert.deepEqual([found['state'], found['resting']], [[[1, 'owner']], 0], 'it is not paused');
    return found;
  },
  async tries(w, found) {
    const { rests } = found;
    assert.ok(typeof rests === 'string', 'nobody knows which one is paused');
    const now = await seen(w, rests);
    assert.ok(Array.isArray(now['again']) && now['again'].length > 1, 'it does not say it again any more');
    assert.deepEqual(now, found, 'a reminder is another one');
  },
};
