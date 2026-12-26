import assert from 'node:assert/strict';
import type { JsonObject, UpcomingFiring } from '@xinu/proto';
import { automationApp } from '../../support/automation-app.ts';
import type { Part, World } from '../part.ts';

const [NAGS, PAUSED] = ['Look at the boiler', 'Turn the compost'];
const DAY = 24 * 60 * 60_000;
const day = (w: World, days: number): string =>
  new Date(w.d.host.clock.now() + days * DAY).toISOString().slice(0, 10);

/** What the two say of themselves, and what a phone would hold of them. */
async function seen({ d }: World): Promise<JsonObject> {
  const app = automationApp(d.phone);
  const all = (await app.all()).filter((a) => [NAGS, PAUSED].includes(a.name));
  const held = (await app.upcoming()).filter((f) => f.text === NAGS);
  const first = held.find((f) => f.nags === undefined);
  const told = ({ firingId, at, nags }: UpcomingFiring): JsonObject => ({ firingId, at, nags: nags ?? null });
  return {
    states: all.map((a) => [a.name, a.enabled, a.holds.map((h) => h.cause)]),
    first: first === undefined ? null : told(first),
    again: held.filter((f) => f.nags === first?.firingId).map(told),
    less: d.rows('SELECT space, kind, class, word FROM attention_rates').map((r) => ({ ...r }) as JsonObject),
  };
}

/** A reminder that says it again until it is done, with days left out and a last day, a paused one, and "less like this". */
export const reminders: Part = {
  ...{ name: 'reminders', letter: 'e' },
  async put(w) {
    const { d } = w;
    const app = automationApp(d.phone);
    await app.remind({
      ...{ text: NAGS, every: 'day', at: '09:00', last: d.host.clock.now() + 9 * DAY },
      ...{ nag: { everyMinutes: 60, mostADay: 3 }, except: [`${day(w, 0)}/${day(w, 3)}`] },
    });
    const { slug } = await app.remind({ text: PAUSED, every: 'day', at: '10:00' });
    await app.reminder(slug, { state: 'change', change: { pause: {} } });
    const [result] = d.rows("SELECT id FROM cards WHERE kind = 'text' AND body LIKE '%new boat%'");
    await d.phone.change('POST', '/attention/less', { itemId: String(result?.['id']), word: 'less' });
    return seen(w);
  },
  async tries(w, found) {
    const now = await seen(w);
    assert.ok(Array.isArray(now['again']) && now['again'].length > 1, 'it does not say it again any more');
    assert.deepEqual(now, found, 'a reminder, or what the owner wants less of, is another one');
  },
};
