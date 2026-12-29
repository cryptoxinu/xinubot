import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { setAutomationGate } from '../../src/engine/registry.ts';
import type { AutomationWork } from '../../src/engine/types.ts';
import { INVITED, endStanding, giveSignedStanding } from '../../src/policy/standing-order.ts';
import { LOCK } from '../../src/unlock/open.ts';
import { calendarStart, eventsOf, factsOf, textOf } from '../support/calendar-start.ts';
import type { AtWork } from '../support/engine-start.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import { NO_LABELS } from '../support/temp-store.ts';

// R-707, point 11: "Every morning decline what clashes with my gym" is the order for each answer, whoever invites.

LOCK.open = true;
const DAY = '2027-01-19';
const DANA = 'dana@firm.example';
const GYM = { bot: 'primary', automation: 'gym' };

test('calendar.ordered_answers: a routine that was ordered to answer invitations gives the bare answer, and words of its own ask', async (t) => {
  const x = await calendarStart(t, {
    wire: () => {
      const work: AutomationWork = {
        ...{ tools: ['calendar'], perRunMicro: 0, model: 'background', models: [] },
        labels: NO_LABELS,
      };
      setAutomationGate(() => null, { work: () => work });
    },
  });
  const account = await x.link('google', sam);
  const book = x.book(sam);
  const invited = (title: string, hour: string) =>
    book.put({
      ...{ title, start: { at: `${DAY}T${hour}`, zone: 'Europe/Vienna' }, by: DANA },
      guests: [{ address: sam.email, answer: 'none' }],
    });
  const [lunch, talk, tea] = [invited('Lunch', '12:00'), invited('Talk', '14:00'), invited('Tea', '16:00')];
  const { keyId } = x.read((r) =>
    r.prepare("SELECT key_id AS keyId FROM approval_keys WHERE state = 'active' LIMIT 1").get(),
  ) as { keyId: string };
  x.tx((tx) => {
    tx.prepare(
      `INSERT INTO automations (bot, slug, own_id, file_sha, version, approved_version, approved_digest, enabled,
         priority, provenance, unread_count, failure_count, budget_hits, holds, space, per_run_micro, per_day_micro,
         created_at)
       VALUES ('primary', 'gym', 'own-1', 'x', 1, 1, 'plan-1', 1, 'normal', 'user', 0, 0, 0, '[]', 'work', 0, 0, 0)`,
    ).run();
    giveSignedStanding(tx, GYM, { acts: [{ ...INVITED, account, people: [] }], key: keyId }, x.clock.now());
  });

  const morning = async (): Promise<AtWork> => {
    const w = await x.atWork({ mode: 'ask', attended: 0, source: 'automation' });
    x.tx((tx) => tx.prepare("UPDATE runs SET automation = 'gym' WHERE id = ?").run([w.run.id]));
    return w;
  };
  const answers = async (w: AtWork, title: string, more: JsonObject = {}) => {
    const all = eventsOf(factsOf(await x.tool(w, 'list', { from: DAY, to: DAY })));
    const eventId = all.find((e) => e['title'] === title)?.['id'] ?? assert.fail(`there is no ${title}`);
    return x.tool(w, 'respond', { account, eventId, response: 'declined', ...more });
  };

  const w = await morning();
  for (const title of ['Lunch', 'Talk']) {
    const c = await answers(w, title);
    assert.equal(c.wait, undefined, textOf(c));
    assert.equal(factsOf(c)['done'], 'respond');
  }
  assert.deepEqual([lunch.guests[0]?.answer, talk.guests[0]?.answer], ['declined', 'declined']);
  assert.equal((await answers(w, 'Tea', { comment: 'I am at the gym.' })).wait?.needs, 'approval');
  await w.end();

  x.tx((tx) => {
    endStanding(tx, GYM, x.clock.now());
  });
  const next = await morning();
  assert.equal((await answers(next, 'Tea')).wait?.needs, 'approval', 'the owner has taken it back');
  assert.equal(tea.guests[0]?.answer, 'none');
  await next.end();
});
