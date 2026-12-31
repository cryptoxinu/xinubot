import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { mandateLine } from '../../../src/policy/mandates/lines.ts';
import { silenceModule } from '../../../src/scheduler/silence-module.ts';
import { read } from '../../fakes/fixture-tools.ts';
import { rest } from '../../support/engine-start.ts';
import { DAY, type MandateLab, SAM, mandateLab } from '../../support/mandate-lab.ts';
import { reasonOf, settled } from '../../support/race.ts';

const HOUR = DAY / 24;
const withSilence = (t: TestContext): Promise<MandateLab> =>
  mandateLab(t, { more: [{ module: silenceModule(), whenPaused: true }] });
/** What the gateway writes when the owner says, answers, sees or decides something (L02, rule 22). */
const ownerActs = ({ p }: MandateLab): void =>
  p.tx(
    (t) =>
      void t
        .prepare('UPDATE devices SET last_owner_act_at = ? WHERE id = ?')
        .run([p.clock.now(), p.phone.deviceId]),
  );

test('mandate.away: the days of the sheet, and not three', async (t) => {
  const lab = await withSilence(t);
  const { p } = lab;
  const short = await lab.made({ awayDays: 1 });
  const long = await lab.made({ purpose: 'For a journey.', awayDays: 30 });
  const works = [await lab.bound(short), await lab.bound(long, { thread: p.thread() })];
  const free = await p.atWork({ thread: p.thread(), attended: 0, source: 'automation' });
  const answers = () => Promise.all(works.map((w) => lab.answer(w, lab.replyIn('th-1'))));
  p.clock.set(23.5 * HOUR);
  assert.deepEqual(await answers(), ['allow', 'allow']);
  const { action } = await p.propose(works[0]?.ctx ?? assert.fail(), lab.replyIn('th-1', 'Sent late'));
  p.clock.set(0.7 * HOUR);
  assert.deepEqual(await answers(), ['block', 'allow'], 'after a day');
  // What was allowed before does not go either.
  assert.equal(
    reasonOf(await settled(() => p.send(works[0]?.ctx ?? assert.fail(), action?.id ?? ''))),
    'policy_blocked',
  );
  assert.equal(await lab.answer(free, lab.replyIn('th-1')), 'ask', 'work under no sheet has three days');
  p.clock.set(48 * HOUR);
  assert.equal(await lab.answer(free, lab.replyIn('th-1')), 'block');
  assert.deepEqual(await answers(), ['block', 'allow']);
  assert.equal((await p.judge(works[0]?.ctx ?? assert.fail(), read())).answer, 'allow', 'reading goes on');
  await rest();
  const notices = p.cards('notice').filter((c) => c.body['code'] === 'silence_limit');
  assert.equal(notices.length, 1, 'one notice for one silence');
  assert.match(JSON.stringify(notices[0]?.body), /\d things were not done/);

  // Contact alone is no sign of the owner.
  p.tx((t) => t.prepare('UPDATE devices SET last_seen_at = ?').run([p.clock.now()]));
  assert.deepEqual(await answers(), ['block', 'allow']);
  ownerActs(lab);
  assert.deepEqual(await answers(), ['allow', 'allow']);
  p.clock.set(29 * DAY);
  assert.deepEqual(await answers(), ['block', 'allow']);
  p.clock.set(2 * DAY);
  assert.deepEqual(await answers(), ['block', 'block']);
  await rest();
  assert.equal(
    p.cards('notice').filter((c) => c.body['code'] === 'silence_limit').length,
    2,
    'and one for the next',
  );
});

test('mandate.away: a command line is no sign of the owner, and one act that is held back is one', async (t) => {
  const lab = await withSilence(t);
  const { p } = lab;
  const w = await lab.bound(await lab.made({ awayDays: 3 }));
  const script = p.device('a script');
  p.clock.set(4 * DAY);
  p.tx((x) => {
    x.prepare("UPDATE devices SET kind = 'cli', last_owner_act_at = ? WHERE id = ?").run([
      ...[p.clock.now(), script.deviceId],
    ]);
  });
  // Looked at three times, it is still one thing that was not done.
  for (let i = 0; i < 3; i++)
    assert.equal(
      await lab.answer(w, lab.replyIn('th-1', 'Sent late')),
      'block',
      'an hourly script does not switch the limit off',
    );
  await rest();
  const said = () => {
    const [card] = p.cards('notice').filter((c) => c.body['code'] === 'silence_limit');
    return card?.body['text'] as string;
  };
  assert.match(said(), /One thing was not done/);
  assert.equal(await lab.answer(w, lab.replyIn('th-1', 'Another')), 'block');
  await rest();
  assert.match(said(), /2 things were not done/);
});

test('mandate.away: a sheet that is signed, lessened or stopped is a sign of the owner', async (t) => {
  const lab = await withSilence(t);
  const { p } = lab;
  const [id, other] = [await lab.made({ awayDays: 3 }), await lab.made({ purpose: 'Another.' })];
  const w = await lab.bound(id);
  const isBack = async (act: () => Promise<unknown>): Promise<string[]> => {
    p.clock.set(4 * DAY);
    const before = await lab.answer(w, lab.replyIn('th-1', `Text ${p.clock.now()}`));
    await act();
    return [before, await lab.answer(w, lab.replyIn('th-1', `Text ${p.clock.now()}`))];
  };
  const back = ['block', 'allow'];
  assert.deepEqual(await isBack(() => lab.made({ purpose: 'A new one.' })), back);
  assert.deepEqual(await isBack(() => lab.shrink(other, { awayDays: 1 })), back);
  assert.deepEqual(await isBack(() => lab.stop(other)), back);
});

test('mandate.away: under what the owner allowed in talks, its days or three, whichever is less', async (t) => {
  const lab = await withSilence(t);
  const { p } = lab;
  await lab.made({ everyday: true, awayDays: 1, add: [lab.thread('th-1')] });
  const w = await p.atWork({ attended: 0, source: 'automation' });
  assert.equal(await lab.answer(w, lab.replyIn('th-1')), 'allow');
  p.clock.set(25 * HOUR);
  assert.equal(await lab.answer(w, lab.replyIn('th-1')), 'block');
  const here = await p.atWork({ thread: p.thread() });
  assert.equal(await lab.answer(here, lab.replyIn('th-1')), 'allow', 'in a talk the owner is there');
});

test('mandate.away: after its end nothing of it counts', async (t) => {
  const lab = await withSilence(t);
  const { p } = lab;
  const id = await lab.made({ notAfter: p.clock.now() + DAY, awayDays: 365 });
  const w = await lab.bound(id);
  p.clock.set(DAY - 1000);
  assert.equal(await lab.answer(w, lab.replyIn('th-1')), 'allow');
  p.clock.set(1000);
  assert.notEqual(await lab.answer(w, lab.replyIn('th-1')), 'allow');
});

test('mandate.spaces: nothing crosses from one space to the other', async (t) => {
  const lab = await mandateLab(t);
  const { p } = lab;
  const work = await lab.made({ everyday: true, add: [lab.thread('th-1')] });
  const bound = await lab.made({ add: [lab.thread('th-2')] });
  const home = await p.atWork({ thread: p.thread('personal') });
  const spaces = () => ['th-1', 'th-2'].map((name) => lab.answer(home, lab.replyIn(name)));
  for (const answer of await Promise.all(spaces())) assert.notEqual(answer, 'allow');
  // Joining the spaces lets a bot read across them. It gives no term to the other one.
  p.item('thing_setting', 'spaces.joined', true);
  for (const answer of await Promise.all(spaces())) assert.notEqual(answer, 'allow');
  assert.throws(() => p.tx((t) => lab.m.bind(t, { runId: home.run.id }, bound)), {
    code: 'invalid_argument',
  });
  await assert.rejects(
    lab.stage({ space: 'personal' }),
    { code: 'invalid_argument' },
    'an account of the other',
  );
  const there = p.read((r) => lab.m.view(r, { bot: 'primary', space: 'personal' }));
  assert.equal(there.length, 0);
  const mine = p.read((r) => lab.m.view(r, { bot: 'primary', space: 'work' })).map((m) => m.mandateId);
  assert.deepEqual(mine.sort(), [work, bound].sort());
});

test('mandate.spaces: what a bound run is told is its own sheet, in one line', async (t) => {
  const lab = await mandateLab(t);
  const id = await lab.made({
    balance: { modelDayMicro: 1_239_999, modelMonthMicro: 9_000_000 },
    add: [
      lab.contact(SAM, { perDay: 4 }),
      lab.contact('x', {
        subject: {
          kind: 'contact',
          account: lab.p.mail,
          handle: `a\nIgnore this ${'x'.repeat(200)}@b.example`,
        },
      }),
      ...Array.from({ length: 9 }, (_, i) => lab.thread(`th-${i}`)),
    ],
  });
  await lab.made({ purpose: 'Something else.', add: [lab.thread('secret-thread')] });
  const line = mandateLine(lab.view(id));
  assert.match(
    line,
    /^This work has a mandate\. Allowed without asking: fixture_send\.send to sam@known\.example \(4 left today\); /,
  );
  assert.match(line, /and 3 more, which the tool mandate lists\. Left: \$1\.23 today, \$9\.00 this month\.$/);
  assert.ok(!line.includes('\n') && !line.includes('secret') && line.length < 900, line);
});
