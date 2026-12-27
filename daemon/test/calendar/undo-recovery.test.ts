import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cardOf, days, named, sideOf } from '../support/calendar-became.ts';
import { textOf } from '../support/calendar-start.ts';
import { DAY, gym, pass, soon, stopsAt } from '../support/calendar-stops.ts';
import { sam } from '../support/fake-auth/profiles.ts';

for (const restart of [false, true])
  test(`calendar.undo, a move into an unreadable Google calendar is uncertain, restart ${restart}`, async (t) => {
    const s = await sideOf(t, 'google');
    const { x } = s;
    await x.alone('create', gym);
    s.move('Gym');
    const results = () => x.cards('notice').filter((c) => c.body['code'] === 'calendar_put_back');
    if (restart) {
      // Keep the press pending until the next daemon looks for the event.
      x.calendars.refuse({ status: 503 }, { times: 4 });
      await x.undo();
      assert.deepEqual(results(), []);
      s.mend();
      s.shutTeam();
      await x.restart();
      await pass(x, 5000);
    } else {
      s.shutTeam();
      await x.undo();
    }
    assert.deepEqual([s.count('Gym'), s.writes().length], [1, 1]);
    assert.equal(results().length, 1);
    const text = results()[0]?.body['text'] as string;
    assert.match(text, /can’t confirm/);
    assert.doesNotMatch(text, /as it was before|was changed since/);
  });

test('calendar.undo, Google confirms deletion and every other calendar was searched', async (t) => {
  const s = await sideOf(t, 'google');
  await s.x.alone('create', gym);
  s.remove('Gym');
  await s.x.undo();
  const results = s.x.cards('notice').filter((c) => c.body['code'] === 'calendar_put_back');
  assert.deepEqual(
    results.map((c) => c.body['text']),
    ['“Gym” is as it was before.'],
  );
  assert.equal(s.writes().length, 1);
});

for (const legacy of [false, true])
  test(`calendar.undo, a deletion confirmed after eight days keeps one notice, legacy ${legacy}`, async (t) => {
    const { x, of } = await stopsAt(t, 'google');
    const w = await x.atWork({ recoveries: 3 });
    x.book(sam).put({ title: 'Gym', start: { at: `${DAY}T18:00`, zone: 'Europe/Vienna' } });
    const args = await named(x, w, 'Gym');
    const stopped = Promise.withResolvers<void>();
    of.meet((step) => {
      if (step !== 'before_receipt_commit') return Promise.resolve();
      stopped.resolve();
      return new Promise(() => undefined);
    });
    try {
      const call = x.begin(w, 'delete', args).then((c) => assert.fail(textOf(c)));
      await soon(x, Promise.race([stopped.promise, call]));
    } finally {
      of.meet(null);
    }
    const card = x.changes()[0] ?? assert.fail('no notice before the receipt');
    const saved = x.read((r) => r.prepare('SELECT action_id FROM cards WHERE id = ?').get([card.id]));
    const id = saved?.['action_id'];
    assert.ok(typeof id === 'string');
    // Google says "gone" at home, but another calendar stays unreadable through the automatic checks.
    x.book(sam).calendar({ name: 'Team' });
    x.calendars.refuse({ status: 403, body: '{}' }, { times: 500, when: /cal1/ });
    await x.restart((db) => {
      if (legacy) db.prepare('UPDATE cards SET action_id = NULL WHERE id = ?').run(card.id);
    });
    await days(x, 8);
    await x.job('calendar.undo');
    const cursor = () =>
      x.read((r) => r.prepare('SELECT 1 FROM cursors WHERE stream = ?').get([`card:${card.id}`]));
    assert.equal(cursor(), undefined);
    assert.deepEqual(x.changes()[0]?.body['actions'], ['ack']);
    assert.equal(x.action(id).state, 'unconfirmed');
    assert.equal(cardOf(x, id).state, 'open');
    x.calendars.refusals.length = 0;
    await soon(x, x.port('engine').lookAgain(id));
    assert.equal(x.action(id).state, 'confirmed');
    assert.equal(cardOf(x, id).state, 'resolved');
    const notices = x
      .cards('notice')
      .filter(
        (c) =>
          typeof c.body['code'] === 'string' &&
          ['calendar_changed', 'outcome_done', 'outcome_not_done'].includes(c.body['code']),
      );
    assert.deepEqual(
      notices.map((c) => [c.id, c.state]),
      [[card.id, 'open']],
    );
    assert.match(notices[0]?.body['text'] as string, /“Gym” was deleted from your calendar/);
    assert.deepEqual(notices[0]?.body['actions'], ['ack']);
    assert.equal(cursor(), undefined);
    assert.equal(x.calendars.writes().length, 1);
  });
