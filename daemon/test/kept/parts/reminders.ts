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
async function seen({ d }: World): Promise<JsonObject> {
  const app = automationApp(d.phone);
  const all = await app.all();
  const upcoming = await app.upcoming();
  const held = upcoming.filter((f) => f.text === TEXT);
  const first = held.find((f) => f.nags === undefined);
  const told = ({ firingId, at, nags }: UpcomingFiring): JsonObject => ({ firingId, at, nags: nags ?? null });
  return {
    states: [TEXT, RESTS].map((name) => {
      const a = all.find((x) => x.name === name);
      return [name, a?.enabled ?? null, a?.holds.map((h) => h.cause) ?? []];
    }),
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
    return seen(w);
  },
  async tries(w, found) {
    const now = await seen(w);
    assert.ok(Array.isArray(now['again']) && now['again'].length > 1, 'it does not say it again any more');
    assert.deepEqual(now, found, 'a reminder is another one');
  },
};
