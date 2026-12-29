import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject, NoticeCard, QuestionCard } from '@xinu/proto';
import { automationApp } from '../support/automation-app.ts';
import { calls, says } from '../support/loop-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { NOT_LEFT_OVER, upkept } from '../support/upkeep.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const WHICH = 'Which reminder do you mean?';

async function start(t: TestContext, turns: Turn[] = []) {
  const d = await wholeDaemon(t, turns);
  assert.equal(await d.host.need('attention'), 'ready', d.lines.slice(-8).join(''));
  const [thread, app] = [await d.thread(), automationApp(d.phone)];
  return {
    ...{ d, app, thread },
    tell: async (...all: string[]): Promise<void> => {
      for (const words of all)
        assert.equal(await d.ask(thread, words), 'succeeded', d.lines.slice(-8).join(''));
    },
    questions: () =>
      d
        .rows(`SELECT id, state, body FROM cards WHERE kind = 'question' AND ${NOT_LEFT_OVER} ORDER BY rowid`)
        .map((c) => {
          const { prompt, options = [] } = JSON.parse(String(c['body'])) as QuestionCard;
          return { id: String(c['id']), state: String(c['state']), prompt, options };
        }),
    texts: async () => (await app.upcoming()).map((f) => f.text),
    line: (): string => {
      const [c] = d.rows("SELECT body FROM cards WHERE kind = 'notice' ORDER BY rowid DESC LIMIT 1");
      return (JSON.parse(String(c?.['body'])) as NoticeCard).text;
    },
    said: (): string => {
      const [m] = d.rows("SELECT blocks FROM messages WHERE role = 'bot' ORDER BY rowid DESC LIMIT 1");
      return m === undefined ? '' : ((JSON.parse(String(m['blocks'])) as { text: string }[])[0]?.text ?? '');
    },
  };
}
const TWO = ['Remind me in 30 hours to call the dentist', 'Remind me in 31 hours to call the bank'];

test('questions.which: it stands for hours after its run, and the answer still does what was asked for', async (t) => {
  const x = await start(t, [says('It is late.')]);
  await x.tell(...TWO, 'forget the call reminder', 'What time is it?');
  await upkept(x.d, 5 * HOUR);
  const [asked, ...more] = x.questions();
  assert.deepEqual([asked?.prompt, asked?.state, more], [WHICH, 'open', []]);
  await x.d.phone.answer(asked?.id ?? '', { option: asked?.options[1] ?? '' });
  assert.equal(x.line(), '“Call the bank” is cancelled and will not come again.');
  assert.deepEqual(await x.texts(), ['Call the dentist']);
});

test('questions.which: the same thing asked twice is one open card, the one that stands last', async (t) => {
  const x = await start(t);
  await x.tell(...TWO, 'forget the call reminder', 'forget the call reminder');
  assert.deepEqual(
    x.questions().map((q) => q.state),
    ['superseded', 'open'],
  );
});

test('questions.which: another word of the owner on one of them ends it, and so does a plain no', async (t) => {
  for (const [words, turns] of [
    ['forget the dentist reminder', []],
    ['Never mind', [says('Fine.')]],
  ] as const) {
    const x = await start(t, [...turns]);
    await x.tell(...TWO, 'forget the call reminder', words);
    await upkept(x.d, 11 * MINUTE);
    assert.deepEqual(
      x.questions().map((q) => q.state),
      ['superseded'],
      words,
    );
  }
});

test('questions.which: an answer that nothing can be done with any more says so in the talk', async (t) => {
  const x = await start(t);
  await x.tell(...TWO, 'forget the call reminder', 'forget the dentist reminder');
  const [asked] = x.questions();
  await x.d.phone.answer(asked?.id ?? '', { option: asked?.options[0] ?? '' });
  assert.equal(x.said(), 'That reminder is done already, so nothing was changed.');
  assert.deepEqual([x.questions()[0]?.state, await x.texts()], ['resolved', ['Call the bank']]);
});

const remind = (args: JsonObject): Turn =>
  calls({ name: 'tool_call', args: { op: 'call', name: 'schedule', operation: 'remind', args } });
async function appointment(t: TestContext, ahead = 0) {
  const x = await start(t);
  // Even after the clock goes back, signed requests must be newer than the daemon.
  x.d.setClock(ahead);
  const [zone] = x.d.rows('SELECT time_zone FROM devices WHERE time_zone IS NOT NULL ORDER BY id LIMIT 1');
  const day = Temporal.Instant.fromEpochMilliseconds(x.d.host.clock.now() + 48 * HOUR)
    .toZonedDateTimeISO((zone?.['time_zone'] as string | undefined) ?? 'UTC')
    .toPlainDate();
  const when = (hour: number) => `am ${day.toLocaleString('de-DE', { weekday: 'long' })} um ${hour}`;
  const next = day.add({ days: 1 }).toString();
  const at = (hour: number) =>
    remind({ text: 'Zahnarzt anrufen', said: { hour, bare: true, day: next, words: when(hour) } });
  return { ...x, next, when, at };
}
/** The model has read another day than the owner has said, so a card asks. */
async function unsure(t: TestContext, times: number, ahead = 0) {
  const x = await appointment(t, ahead);
  for (let n = 0; n < times; n++) x.d.script.add(x.at(9), says('Die Karte fragt.'));
  const german = `Erinnere mich ${x.when(9)} an Zahnarzt anrufen`;
  await x.tell(german);
  assert.match(x.questions()[0]?.prompt ?? '', /^Is this right\? “Zahnarzt anrufen”, on /);
  return { ...x, german };
}

test('questions.form: "Is this right?" stands until its time is over, and "Yes" sets it hours later', async (t) => {
  const x = await unsure(t, 1);
  await upkept(x.d, 5 * HOUR);
  const [asked] = x.questions();
  assert.equal(asked?.state, 'open');
  await x.d.phone.answer(asked.id, { option: 'Yes' });
  assert.deepEqual(
    (await x.app.upcoming()).map(({ local }) => local),
    [`${x.next}T09:00`],
  );
});

test('questions.form: "Yes" after its time says that the time is over, and the upkeep takes the card away', async (t) => {
  const late = await unsure(t, 1);
  late.d.setClock(5 * 24 * HOUR);
  const [asked] = late.questions();
  await late.d.phone.answer(asked?.id ?? '', { option: 'Yes' });
  assert.equal(late.said(), 'That time is over by now, so nothing was set. Say when it should come.');
  assert.deepEqual(await late.texts(), []);

  const over = await unsure(t, 1);
  await upkept(over.d, 5 * 24 * HOUR);
  assert.deepEqual(
    over.questions().map((q) => q.state),
    ['superseded'],
  );
});

test('questions.form: what was put away or asked anew is asked again, on one open card', async (t) => {
  const x = await unsure(t, 2);
  await x.tell(x.german);
  assert.deepEqual(
    x.questions().map((q) => q.state),
    ['superseded', 'open'],
  );
});

test('questions.which: a repeat replaces a question kept before the upgrade', async (t) => {
  const x = await start(t);
  await x.tell(...TWO, 'forget the call reminder');
  x.d.store.tx((tx) => {
    tx.prepare(
      `UPDATE cursors SET position = json_remove(position, '$.asks', '$.said', '$.firings', '$.acts')
       WHERE account_id = 'question:reminder_which'`,
    ).run([]);
  });
  await x.tell('forget the call reminder');
  assert.deepEqual(
    x.questions().map((q) => q.state),
    ['superseded', 'open'],
  );
});

const ANEW = 'You have said that anew since, so I set no second one.';

test('questions.form: a reminder made in the app on the same tick takes the place of the question', async (t) => {
  const x = await unsure(t, 1);
  const [q] = x.questions();
  assert.ok(q);
  const [card] = x.d.rows('SELECT created_at FROM cards WHERE id = ?', q.id);
  const at = Number(card?.['created_at']);
  t.mock.method(x.d.host.clock, 'now', () => at);
  const made = await x.app.remind({ text: 'Zahnarzt anrufen', at: '2h' });
  await x.d.phone.answer(q.id, { option: 'Yes' });
  assert.deepEqual(
    (await x.app.upcoming()).map((f) => f.slug),
    [made.slug],
  );
  assert.equal(x.said(), ANEW);
});

test('questions.form: a later request in the talk wins even after the clock goes back', async (t) => {
  const x = await unsure(t, 1, 2 * HOUR);
  const [q] = x.questions();
  assert.ok(q);
  x.d.setClock(-HOUR);
  await x.tell('Remind me in 2 hours to Zahnarzt anrufen');
  assert.deepEqual(await x.texts(), ['Zahnarzt anrufen']);
  await x.d.phone.answer(q.id, { option: 'Yes' });
  assert.deepEqual(await x.texts(), ['Zahnarzt anrufen']);
  assert.equal(x.said(), ANEW);
});

test('questions.form: an older reminder still leaves room for another after the clock goes back', async (t) => {
  const x = await appointment(t, 2 * HOUR);
  const made = await x.app.remind({ text: 'Zahnarzt anrufen', at: '2h' });
  x.d.setClock(-HOUR);
  x.d.script.add(x.at(9), says('Die Karte fragt.'));
  await x.tell(`Erinnere mich ${x.when(9)} an Zahnarzt anrufen`);
  const [q] = x.questions();
  assert.ok(q);
  await x.d.phone.answer(q.id, { option: 'Yes' });
  const [first, second, ...more] = await x.app.upcoming();
  assert.deepEqual([first?.slug, second?.local, more], [made.slug, `${x.next}T09:00`, []]);
});

test('questions.form: confirming one time keeps the other time asked for together with it', async (t) => {
  const x = await appointment(t);
  x.d.script.add(x.at(9), x.at(11), says('Die Karten fragen.'));
  await x.tell(`Erinnere mich ${x.when(9)} und ${x.when(11)} an Zahnarzt anrufen`);
  const [first, second] = x.questions();
  assert.ok(first && second);
  assert.notEqual(first.prompt, second.prompt);
  x.d.setClock(MINUTE);
  await x.d.phone.answer(first.id, { option: 'Yes' });
  await upkept(x.d, 11 * MINUTE);
  assert.equal(x.questions()[1]?.state, 'open');
  await x.d.phone.answer(second.id, { option: 'Yes' });
  assert.deepEqual((await x.app.upcoming()).map(({ local }) => local).sort(), [
    `${x.next}T09:00`,
    `${x.next}T11:00`,
  ]);
});

async function moved(t: TestContext, hour: string, inTalk = false) {
  const x = await appointment(t, 2 * HOUR);
  if (inTalk) await x.tell('Remind me in 2 hours to Zahnarzt anrufen');
  else await x.app.remind({ text: 'Zahnarzt anrufen', at: `${x.next}T11:00` });
  const [made] = await x.app.upcoming();
  assert.ok(made);
  x.d.script.add(x.at(9), says('Die Karte fragt.'));
  await x.tell(`Erinnere mich ${x.when(9)} an Zahnarzt anrufen`);
  const [q] = x.questions();
  assert.equal(q?.state, 'open');
  x.d.setClock(-HOUR);
  const at = `${x.next}T${hour}:00`;
  await x.app.reminder(made.slug, { state: 'edit', at });
  const times = (await x.app.upcoming()).map(({ local }) => local);
  assert.deepEqual(times, [at]);
  return { ...x, q, made, at };
}

test('questions.form: moving an older reminder to the time on the card leaves just one', async (t) => {
  const x = await moved(t, '09');
  await x.d.phone.answer(x.q.id, { option: 'Yes' });
  const after = await x.app.upcoming();
  assert.deepEqual(
    after.map((f) => f.slug),
    [x.made.slug],
  );
  assert.equal(x.said(), ANEW);
});

test('questions.form: moving an older reminder to another time still allows both', async (t) => {
  const x = await moved(t, '10');
  await x.d.phone.answer(x.q.id, { option: 'Yes' });
  const times = (await x.app.upcoming()).map(({ local }) => local);
  assert.deepEqual(times.sort(), [`${x.next}T09:00`, x.at]);
});

test('questions.form: moving an older reminder made in the talk retires the matching card', async (t) => {
  const x = await moved(t, '09', true);
  await upkept(x.d, 11 * MINUTE);
  assert.equal(x.questions()[0]?.state, 'superseded');
  assert.deepEqual(await x.texts(), ['Zahnarzt anrufen']);
});
