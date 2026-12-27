import assert from 'node:assert/strict';
import type { AutomationView, JsonObject, ReminderCard } from '@xinu/proto';
import { automationApp } from '../../support/automation-app.ts';
import { WHY, automation } from '../../support/automations.ts';
import { until } from '../../support/model-lab.ts';
import type { Part, World } from '../part.ts';
import { says, uses } from '../talk.ts';

const PROMPT = 'Write down what is new at the club.';
const [SIGNED, PAUSED] = ['club', 'tide'];
/** What they set up in the later build. */
const [LATER, LATER_PROMPT] = ['harbour', 'Write down what is new at the harbour.'];
const TEXT = 'Take the bread out';

const partOf = ({ enabled, approvedVersion, holds, next, last, unread }: AutomationView) => ({
  ...{ enabled, approved: approvedVersion ?? null, holds: holds.map((h) => h.cause) },
  ...{ next, last: last?.state ?? null, unread },
});
/** When it comes next is counted anew after a rest. */
const lasting = (part: JsonObject): JsonObject => ({ ...part, next: null });
const reminded = ({ d }: World): ReminderCard[] =>
  d
    .rows("SELECT body FROM cards WHERE kind = 'reminder'")
    .map((c) => JSON.parse(String(c['body'])) as ReminderCard);

/** What the owner has said they want no notification for, in the words of the page. */
const isHushed = async ({ d }: World): Promise<boolean> => {
  const { lines } = await d.phone.call('GET', '/memory/search?space=personal');
  return JSON.stringify(lines ?? []).includes('never come with a notification');
};

/** Sets one up that the owner signs, and lets it run now. */
async function runsOnce({ d }: World, slug: string, prompt: string): Promise<void> {
  const app = automationApp(d.phone);
  const { ref } = await app.put(automation({ slug, prompt, why: WHY }));
  await app.enable(ref);
  await app.run(slug);
  const done = "SELECT 1 FROM occurrences WHERE state = 'done' AND automation = ?";
  await until(`${slug} has run`, () => d.rows(done, slug).length === 1);
}

/**
 * Work that begins by itself: one that the owner signed and that has run and rings no more, one that they paused, and a reminder that their
 * phone holds, whose time passes while the Mac of a kept installation is off.
 */
export const automations: Part = {
  ...{ name: 'automations', letter: 'e' },
  talk: {
    [PROMPT]: [uses('send_card', { op: 'text', markdown: 'The club has a new boat.' }), says('Done.')],
    [LATER_PROMPT]: [
      uses('send_card', { op: 'text', markdown: 'The harbour has a new pier.' }),
      says('Done.'),
    ],
  },
  async put(w) {
    const { d } = w;
    const app = automationApp(d.phone);
    await runsOnce(w, SIGNED, PROMPT);
    const [boat] = d.rows("SELECT id FROM cards WHERE kind = 'text' AND body LIKE '%new boat%'");
    await d.phone.change('POST', '/attention/less', { itemId: String(boat?.['id']), word: 'never' });
    assert.ok(await isHushed(w), 'it is not kept that the owner wants no notification for it');
    await app.put(automation({ slug: PAUSED }));
    await app.state(PAUSED, 'pause');

    await app.remind({ text: TEXT, at: '20m' });
    const [firing] = await app.upcoming();
    const { firingId, rev } = firing ?? assert.fail('the reminder does not come');
    await d.phone.change('POST', '/reminders/held', { deviceId: d.phone.id, held: [{ firingId, rev }] });
    return { firingId, signed: partOf(await app.one(SIGNED)), paused: partOf(await app.one(PAUSED)) };
  },
  async tries(w, { firingId, signed, paused }) {
    const { d } = w;
    const app = automationApp(d.phone);
    await until('the reminder comes', () => reminded(w).length > 0);
    assert.deepEqual(
      reminded(w).map((c) => [c.firingId, c.text, c.late]),
      [[firingId, TEXT, true]],
      'it comes once, and says that it is late',
    );
    assert.deepEqual(
      d.rows('SELECT device_id, firing_id FROM held_firings').map((h) => Object.values(h)),
      [[d.phone.id, firingId]],
      'nobody knows any more what the phone says by itself',
    );
    assert.deepEqual(partOf(await app.one(SIGNED)), signed, 'what the owner signed is another one');
    assert.deepEqual(partOf(await app.one(PAUSED)), paused, 'what the owner paused is another one');
    assert.ok(await isHushed(w), 'work that the owner has silenced rings again');
    assert.deepEqual(
      d.rows('SELECT DISTINCT automation FROM runs WHERE automation IS NOT NULL').map((r) => r['automation']),
      [SIGNED],
    );
    // The step of a system is not one of these: see `systems.ts`.
    const came = d.rows(
      `SELECT 1 FROM deliveries x LEFT JOIN occurrences o ON o.id = x.occurrence_id
       WHERE ifnull(o.automation, '') NOT GLOB 'sys-*'`,
    );
    assert.equal(came.length, 2, 'the result and the reminder, once each');
  },
  async between(w) {
    await automationApp(w.d.phone).state(SIGNED, 'pause');
    await runsOnce(w, LATER, LATER_PROMPT);
    return { later: LATER };
  },
  /** All of it rests until one signature of the owner. Then it is as they left it, and nothing is made up for. */
  async returns(w, { signed, paused, between }) {
    const { d } = w;
    const app = automationApp(d.phone);
    const { resting = [] } = await app.list();
    // The same signature starts the reminders of the parts behind this one. What the owner never allowed is no part of it.
    const allowed = d.rows(
      'SELECT slug FROM automations WHERE approved_version IS NOT NULL ORDER BY bot, slug',
    );
    assert.ok(allowed.length >= 3, 'what the owner had set up is gone');
    assert.deepEqual(
      resting.map((sheet) => sheet.ref.slug),
      allowed.map((a) => a['slug']),
      'what rests is not offered to be signed',
    );
    assert.deepEqual(reminded(w), [], 'a reminder came before the owner let it');
    // What they paused in the later build is paused again, also after that signature. What they made there is gone.
    if (between !== undefined)
      await until(
        'what was paused since rests again',
        () =>
          d.rows("SELECT 1 FROM meta WHERE key = 'update_again' AND value LIKE '%automations%'").length === 0,
      );
    const holds = between === undefined ? (signed as JsonObject)['holds'] : ['owner'];
    await app.restore(...resting.map((sheet) => sheet.ref));
    assert.deepEqual(lasting(partOf(await app.one(SIGNED))), { ...lasting(signed as JsonObject), holds });
    assert.ok(
      !(await app.all()).some((a) => a.slug === LATER),
      'what was made in the later build is still there',
    );
    assert.deepEqual(lasting(partOf(await app.one(PAUSED))), lasting(paused as JsonObject));
    assert.equal(d.rows('SELECT 1 FROM runs WHERE automation IS NOT NULL').length, 1, 'it ran by itself');
  },
};
