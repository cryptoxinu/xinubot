import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AttentionLessAnswer, HeldBackAnswer, NoticeCard } from '@xinu/proto';
import { classOf } from '../../src/attention/classes.ts';
import { heldBack, heldWords } from '../../src/attention/held.ts';
import { setWord } from '../../src/attention/less.ts';
import { attentionModule } from '../../src/attention/module.ts';
import { Visibility } from '../../src/gateway/private.ts';
import type { KnownLine } from '../../src/memory/known-lines.ts';
import { automationApp } from '../support/automation-app.ts';
import { WHY, automation, every } from '../support/automations.ts';
import { calls, says } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import { DAY, HOUR, schedulerLab } from '../support/scheduler-lab.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

test('attention.less: what the owner wants less of makes no sound, and everything else speaks as before', async (t) => {
  const lab = await schedulerLab(t, { modules: () => [attentionModule()] });
  lab.scripts.answer = () => ({ result: 'report', text: 'It is there.' });
  await lab.make(automation({ trigger: every('5 10,12,14 * * *') }));
  await lab.make(automation({ slug: 'tide', name: 'The tide', trigger: every('35 10,12,14 * * *') }));
  const opened = (): void =>
    void lab.b.tx((x) => x.prepare('UPDATE automations SET unread_count = 0').run([]));
  await lab.pass(2 * HOUR, 10 * 60_000);
  assert.equal(lab.pushes.sent.length, 2);

  const first = lab.pushes.sent[0]?.subject.split(':')[1] ?? '';
  const c = lab.b.read((r) => classOf(r, first)) ?? assert.fail('it is a result');
  assert.deepEqual([c.space, c.of], ['personal', { bot: 'primary', slug: 'shop' }]);
  assert.ok(!JSON.stringify(c.class).includes('shop'), 'the class names nothing');
  lab.b.tx((x) => setWord(x, c, 'less', lab.b.clock.now()));
  opened();
  await lab.pass(2 * HOUR, 10 * 60_000);
  assert.equal(lab.pushes.sent.length, 3, 'only the tide');
  const held = (days?: number) =>
    lab.b.read((r) =>
      heldBack(r, {
        ...{ now: lab.b.clock.now(), seen: new Visibility(r, lab.b.phone.deviceId) },
        ...(days === undefined ? {} : { days }),
      }),
    );
  assert.deepEqual(
    held().map((x) => [x.reason, x.kind, x.space]),
    [['you_said_less', 'result', 'personal']],
  );

  lab.b.tx((x) => setWord(x, c, 'more', lab.b.clock.now()));
  opened();
  await lab.pass(2 * HOUR, 10 * 60_000);
  assert.equal(lab.pushes.sent.length, 5, 'both speak again');
  await lab.pass(2 * DAY, HOUR);
  assert.ok(held(1).every((x) => x.reason !== 'you_said_less'));
  assert.ok(held().some((x) => x.reason === 'you_said_less'));
});

test('attention.held: the words count each reason, and an empty week says so', () => {
  const row = { itemId: 'crd_1', kind: 'result', at: 0, threadId: 'thr_1', bot: 'primary', space: 'work' };
  assert.equal(heldWords([]), 'I held nothing back in the last 7 days.');
  assert.equal(
    heldWords([{ ...row, reason: 'budget' }]),
    'I held back one thing in the last 7 days: 1 came after the last notification of a day. Everything is in the inbox and in its talk.',
  );
  assert.equal(
    heldWords([
      { ...row, reason: 'quiet_hours' },
      { ...row, reason: 'you_said_less' },
      { ...row, reason: 'quiet_hours' },
    ]),
    'I held back 3 things in the last 7 days: 2 came while it was quiet and 1 came from work you want to hear less of. Everything is in the inbox and in its talk.',
  );
});

test('attention.daemon: said in the talk or by a button, it holds at once, with one line and Undo', async (t) => {
  const x = await wholeDaemon(t, [
    calls({ name: 'send_card', args: { op: 'text', markdown: 'The shop has three lamps left.' } }),
    says('Done.'),
  ]);
  assert.equal(await x.host.need('attention'), 'ready', x.lines.slice(-8).join(''));
  // Keep the scheduled card between 09:00 and 21:00 in the test phone's zone.
  const zone =
    new Date(x.host.clock.now()).getUTCHours() < 12 ? 'Asia/Tokyo' : 'America/Argentina/Buenos_Aires';
  x.store.tx((tx) => tx.prepare("UPDATE devices SET time_zone = ? WHERE kind = 'phone'").run([zone]));
  const app = automationApp(x.phone);
  const { ref } = await app.put(
    automation({
      ...{ prompt: 'Look at the shop.', why: WHY },
      trigger: { kind: 'once', at: x.host.clock.now() + 3000 },
    }),
  );
  await app.enable(ref);
  await until('it is done', () => x.rows("SELECT id FROM occurrences WHERE state = 'done'").length === 1);
  const [card] = x.rows("SELECT id, thread_id FROM cards WHERE kind = 'text'");
  const [item, thread] = [String(card?.['id']), String(card?.['thread_id'])];
  const words = () => x.rows('SELECT word FROM attention_rates').map((r) => r['word']);
  const line = () => {
    const [last] = x.rows("SELECT id, body FROM cards WHERE kind = 'notice' ORDER BY id DESC LIMIT 1");
    return { id: String(last?.['id']), ...(JSON.parse(String(last?.['body'])) as NoticeCard) };
  };
  const asked = x.script.seen.length;

  assert.equal(await x.ask(thread, 'Less like this, please'), 'succeeded');
  assert.deepEqual([line().code, words()], ['attention_less', ['less']]);
  await x.phone.answer(line().id, { action: 'undo' });
  assert.deepEqual(words(), []);

  const less = async (itemId: string, word: string) =>
    (await x.phone.change('POST', '/attention/less', { itemId, word })) as unknown as AttentionLessAnswer;
  assert.deepEqual(await less(item, 'never'), { word: 'never' });
  assert.deepEqual(words(), ['never']);
  const lines = async () =>
    ((await x.phone.call('GET', '/memory/search?space=personal'))['lines'] ?? []) as unknown as KnownLine[];
  const [known] = await lines();
  assert.equal(known?.text, 'Results of “shop” never come with a notification.');
  const [method, path] = (known?.undo.route ?? '').split(' ');
  await x.phone.change(method as 'POST', path ?? '', known?.undo.body ?? {});
  assert.deepEqual([words(), await lines()], [[], []], 'the line takes it back');
  await less(item, 'never');
  assert.deepEqual(await less(item, 'more'), { word: 'more' });
  assert.deepEqual(words(), []);
  await assert.rejects(less(line().id, 'less'), /unsupported/, 'a line of ours is no such thing');
  await assert.rejects(less('crd_01JZ0000000000000000000009', 'less'), /not_found/);

  assert.equal(await x.ask(thread, 'What did you hold back?'), 'succeeded');
  assert.equal(line().text, 'I held nothing back in the last 7 days.');
  const held = (await x.phone.call('GET', '/attention/held?days=7')) as unknown as HeldBackAnswer;
  assert.deepEqual(held.rows, []);
  assert.equal(x.script.seen.length, asked, 'no model was asked');

  // Files that were found are a result like any other, until a run waits for the owner to choose one.
  const [of] = x.rows('SELECT run_id FROM cards WHERE id = ?', item);
  const found = { findId: 'fpk_01JZ0000000000000000000000', request: 'lamps', for: 'chat' } as const;
  const classAs = (more: { waits?: true }) =>
    x.store.tx((tx) => {
      const id = tx.putCard({
        ...{ kind: 'files', threadId: thread, runId: String(of?.['run_id']), createdBy: 'bot' },
        ...{
          labels: NO_LABELS,
          fallback: 'Files',
          body: { ...found, candidates: [], more: 0, looked: [], ...more },
        },
      });
      return classOf(tx, id)?.kind;
    });
  assert.deepEqual([classAs({}), classAs({ waits: true })], ['result', undefined]);
  // And so does a run that asks for something secret.
  const form = x.store.tx((tx) => {
    const id = tx.putCard({
      ...{ kind: 'secret_form', threadId: thread, runId: String(of?.['run_id']), createdBy: 'bot' },
      ...{
        labels: NO_LABELS,
        body: { itemKind: 'code', fields: [{ name: 'code', secret: true }], why: 'It asks' },
      },
    });
    return classOf(tx, id);
  });
  assert.equal(form, null);
});

test('attention.daemon: words about a later answer are not about a result above it, also after the clock was put back', async (t) => {
  const x = await wholeDaemon(t, [
    calls({ name: 'send_card', args: { op: 'text', markdown: 'The shop has three lamps left.' } }),
    ...[says('Done.'), says('They are red.'), says('I will be brief.')],
  ]);
  assert.equal(await x.host.need('attention'), 'ready', x.lines.slice(-8).join(''));
  // No request may be older than the daemon.
  x.setClock(3 * HOUR);
  const app = automationApp(x.phone);
  const { ref } = await app.put(
    automation({
      ...{ prompt: 'Look at the shop.', why: WHY },
      trigger: { kind: 'once', at: x.host.clock.now() + 3000 },
    }),
  );
  await app.enable(ref);
  await until('it is done', () => x.rows("SELECT id FROM occurrences WHERE state = 'done'").length === 1);
  const thread = String(x.rows("SELECT thread_id FROM cards WHERE kind = 'text'")[0]?.['thread_id']);

  x.setClock(-HOUR);
  assert.equal(await x.ask(thread, 'What colour are they?'), 'succeeded');
  assert.equal(await x.ask(thread, 'Less like this, please'), 'succeeded');
  assert.deepEqual(x.rows('SELECT word FROM attention_rates'), []);
  assert.equal(x.script.seen.length, 4, 'the bot hears it');
});
