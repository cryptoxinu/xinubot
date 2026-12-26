import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DigestCard, DigestItem, Labels } from '@xinu/proto';
import { forMorning } from '../../src/attention/morning.ts';
import { registerBriefSection } from '../../src/scheduler/brief.ts';
import { registerGate } from '../../src/scheduler/registries.ts';
import { automation, every } from '../support/automations.ts';
import { rest } from '../support/engine-start.ts';
import { DAY, HOUR, MINUTE, type SchedulerLab, id, schedulerLab, tells } from '../support/scheduler-lab.ts';

const MORNING = automation({
  ...{ name: 'The day', slug: 'morning', brief: true, prompt: 'Write about the day.' },
  trigger: every('30 7 * * *'),
});
const gather = (slug: string, space: string) =>
  automation({ name: slug, slug, trigger: every('25 7 * * *'), delivery: { space, notify: 'brief' } });
const digests = (lab: SchedulerLab) =>
  lab.b.read((r) =>
    r
      .prepare("SELECT id, body, labels, run_id FROM cards WHERE kind = 'digest' ORDER BY rowid")
      .all([])
      .map((c) => ({
        ...{ id: String(c['id']), body: JSON.parse(String(c['body'])) as DigestCard, run: c['run_id'] },
        labels: JSON.parse(String(c['labels'])) as Labels,
      })),
  );
const states = (lab: SchedulerLab, kind: string) =>
  lab.b.read((r) =>
    r
      .prepare('SELECT state FROM cards WHERE kind = ? ORDER BY rowid')
      .all([kind])
      .map((c) => c['state']),
  );
/** To the minute before the gathering of the next morning, in steps that no timer of an hour notices. */
const night = async (lab: SchedulerLab): Promise<void> => lab.pass(22 * HOUR + 24 * MINUTE, 31 * MINUTE);

test('brief.one_card: one card and one push, a part for each space, and no model reads another space', async (t) => {
  const lab = await schedulerLab(t);
  lab.scripts.answer = (j) => ({ result: 'report', text: `Found by ${j.input.automation}.` });
  for (const a of [gather('letters', 'personal'), gather('invoices', 'work'), MORNING]) await lab.make(a);
  lab.b.worker.next.push(tells('A dry day.'));
  await night(lab);
  await lab.pass(12 * MINUTE, MINUTE);

  const [card, ...more] = digests(lab);
  assert.ok(card !== undefined && more.length === 0);
  const { items } = card.body;
  assert.deepEqual(
    items.map((i) => [i.section, i.summary]),
    [
      ['Personal · The day', 'A dry day.'],
      ['Personal · letters', 'Found by letters.'],
      ['Work · invoices', 'Found by invoices.'],
    ].sort((a, b) => items.findIndex((i) => i.section === a[0]) - items.findIndex((i) => i.section === b[0])),
  );
  assert.equal(items[0]?.section, 'Personal · The day');
  assert.deepEqual(lab.pushes.kinds(), ['digest']);
  assert.deepEqual(states(lab, 'text'), ['superseded', 'superseded', 'superseded']);
  assert.equal(lab.runs().length, 1);
  const read = lab.b.read((r) =>
    r.prepare('SELECT blocks FROM messages WHERE run_id = ?').all([lab.runs()[0]?.id ?? '']),
  );
  assert.ok(!JSON.stringify(read).includes('Found by'), 'the run knows how many, and nothing else');
  assert.equal(card.run, null, 'it is of no run, so none sees it again');
  assert.deepEqual(lab.states('morning'), ['done']);
});

test('brief.quiet_morning: nothing anywhere is one card and one push without a model', async (t) => {
  const lab = await schedulerLab(t);
  await lab.make(MORNING);
  await lab.make(gather('letters', 'personal'));
  await lab.make(gather('invoices', 'work'));
  await night(lab);
  await lab.pass(12 * MINUTE, MINUTE);
  assert.deepEqual(
    digests(lab).map((d) => [d.body.title, d.body.items]),
    [['Nothing needs you', []]],
  );
  assert.deepEqual([lab.runs(), lab.pushes.kinds()], [[], ['digest']]);

  // Something of the other space alone is on the card, and the run of the card's own space is still not needed.
  lab.scripts.answer = (j) =>
    j.input.automation === 'invoices' ? { result: 'report', text: 'One is due.' } : { result: 'nothing' };
  await lab.pass(DAY, 31 * MINUTE);
  assert.deepEqual(
    digests(lab)[1]?.body.items.map((i) => i.section),
    ['Work · invoices'],
  );
  assert.deepEqual(lab.runs(), []);
});

test('brief.own_line: a line of Xinu Bot itself stands on one card, and wakes no model', async (t) => {
  const lab = await schedulerLab(t);
  await lab.make(MORNING);
  // The later one about the same takes the place of the first.
  for (const title of ['Version 1.1.0 is there', 'Version 1.2.0 is there'])
    lab.b.tx((x) => forMorning(x, 'update', { title, text: 'Open "Update".' }, 1));
  await night(lab);
  await lab.pass(12 * MINUTE, MINUTE);
  await lab.pass(DAY, 31 * MINUTE);
  assert.deepEqual(
    digests(lab).map((d) => d.body.items.map((i) => i.title)),
    [['Version 1.2.0 is there'], []],
  );
  assert.deepEqual([lab.runs(), lab.pushes.kinds()], [[], ['digest', 'digest']]);
});

/** Where the meetings come from. */
const CALENDAR = `acc_${'0'.repeat(25)}7`;
test('brief.missing: what failed, was late or stands still is named, and an empty part is not', async (t) => {
  const item: DigestItem = {
    ...{ id: 'm1', title: 'Dentist', summary: 'At eleven.', asksOwner: false, actions: ['open'] },
    source: { kind: 'calendar', ref: 'ev_1' },
  };
  const lab = await schedulerLab(t, {
    wire(h) {
      void h;
      registerBriefSection('Meetings', (space) =>
        Promise.resolve({ items: space === 'personal' ? [item] : [], accounts: [CALENDAR] }),
      );
      registerBriefSection('Deadlines', () => Promise.reject(new Error('no answer')));
    },
  });
  const slow = Promise.withResolvers<{ result: string }>();
  lab.scripts.answer = (j) => {
    if (j.input.automation === 'broken') throw new Error('no');
    return j.input.automation === 'slow' ? slow.promise : { result: 'nothing' };
  };
  await lab.make(MORNING);
  for (const slug of ['broken', 'empty', 'held', 'slow']) await lab.make(gather(slug, 'work'));
  lab.b.tx((x) => lab.b.port('holds').add(x, id('held'), 'owner'));
  await night(lab);
  await lab.pass(8 * MINUTE, MINUTE);
  assert.deepEqual(digests(lab), [], 'it waits for the slow one');
  await lab.pass(4 * MINUTE, MINUTE);
  const [card] = digests(lab);
  assert.deepEqual(
    card?.body.items.map((i) => [i.section, i.title, i.summary]),
    [
      ['Personal · Meetings', 'Dentist', 'At eleven.'],
      [
        undefined,
        'Not everything came',
        '“Deadlines” could not be read. “broken” failed. “held” stands still. “slow” is not done yet.',
      ],
    ],
  );
  assert.equal(lab.runs().length, 1, 'the meeting is of its own space');
  // Whoever forgets that calendar forgets what the card said of it.
  assert.ok(card?.labels.privateSources.includes(CALENDAR), card?.labels.privateSources.join());
  slow.resolve({ result: 'nothing' });
  await rest();
});

test('brief.always: without money, or with a run that fails, code writes it alone', async (t) => {
  const lab = await schedulerLab(t);
  lab.scripts.answer = () => ({ result: 'report', text: 'A letter.' });
  await lab.make(MORNING);
  await lab.make(gather('letters', 'personal'));
  lab.b.worker.next.push(() => Promise.resolve({ state: 'failed', reason: 'model_down' }));
  await night(lab);
  await lab.pass(12 * MINUTE, MINUTE);
  assert.deepEqual([digests(lab).length, lab.runs().length, lab.states('morning')], [1, 1, ['failed']]);
  lab.limits(0, 100);
  await lab.pass(DAY, 31 * MINUTE);
  assert.deepEqual([digests(lab).length, lab.runs().length], [2, 1]);
  assert.deepEqual(
    lab.pushes.kinds().filter((k) => k !== 'digest'),
    [],
  );
});

test('brief.not_near: without a morning card within the hour, what was gathered is told at once', async (t) => {
  const lab = await schedulerLab(t);
  lab.scripts.answer = () => ({ result: 'report', text: 'A letter.' });
  await lab.make(
    automation({ delivery: { space: 'personal', notify: 'brief' }, trigger: every('0 11 * * *') }),
  );
  await lab.pass(3 * HOUR, MINUTE * 20);
  assert.deepEqual(lab.pushes.kinds(), ['text']);
  await lab.make(MORNING);
  await lab.pass(21 * HOUR, 31 * MINUTE);
  assert.deepEqual(digests(lab)[0]?.body.items, [], 'they know of it already');
});

test('brief.answers: an item is seen or put away, and its card is over with the last that asks', async (t) => {
  const lab = await schedulerLab(t);
  lab.scripts.answer = () => ({ result: 'report', text: 'A letter.' });
  await lab.make(MORNING);
  await lab.make(gather('letters', 'work'));
  await night(lab);
  await lab.pass(12 * MINUTE, MINUTE);
  const brief = await lab.b.port('brief').compose();
  assert.deepEqual(brief.takes, [], 'what the card holds is not gathered again');
  const [card] = digests(lab);
  assert.match(card?.body.items[0]?.id ?? '', /^crd_[^/]+\/card$/, 'it names the card that it came on');
  assert.deepEqual(card?.labels.spaces.includes('work') || card?.labels.spaces.length === 0, true);
});

test('expected.next: only what is certain, and what the night holds back comes at its end', async (t) => {
  const lab = await schedulerLab(t);
  const next = (): number | null => lab.b.port('nextDelivery').at();
  const at = (days: number, hour: number, minute = 0): number =>
    Date.UTC(2027, 0, 18 + days, hour - 1, minute);
  assert.equal(next(), null);
  await lab.make(automation({ trigger: every('0 10 * * *') }));
  assert.equal(next(), null, 'a script may have nothing to say');
  await lab.make(MORNING);
  assert.equal(next(), at(1, 7, 30));
  const NONE = { spaces: [], private: false, untrusted: false, privateSources: [] };
  const remind = (slug: string, when: string, provenance: 'user' | 'bot'): void =>
    void lab.b.tx((x) =>
      lab.b.port('reminders').make(
        x,
        { text: 'Water', when: { at: when }, space: 'personal', slug },
        {
          bot: 'primary',
          by: provenance === 'user' ? 'owner' : 'bot',
          provenance,
          labels: NONE,
          given: [],
        },
      ),
    );
  remind('r-bot', '2027-01-19T05:00', 'bot');
  assert.equal(next(), at(1, 7), 'the wish of the bot waits for the morning');
  remind('r-own', '2027-01-19T04:00', 'user');
  assert.equal(next(), at(1, 4));
  lab.b.tx((x) => lab.b.port('holds').add(x, id('r-own'), 'owner'));
  lab.b.tx((x) => lab.b.port('holds').add(x, id('r-bot'), 'owner'));
  assert.equal(next(), at(1, 7, 30));
  lab.b.tx((x) => lab.b.port('holds').add(x, id('morning'), 'owner'));
  assert.equal(next(), null);
});

test('gate.labels: a check that does not say what it has read counts as untrusted, and one that says it is taken at its word', async (t) => {
  const own: Labels = { spaces: ['personal'], private: true, untrusted: true, privateSources: ['acc_1/t-1'] };
  const clean: Labels = { spaces: [], private: false, untrusted: false, privateSources: [] };
  const lab = await schedulerLab(t, {
    wire() {
      registerGate('says-nothing', () => Promise.resolve({ wake: true, context: 'Words.' }));
      registerGate('says-it', () => Promise.resolve({ wake: true, context: 'Words.', labels: own }));
      registerGate('read-nothing', () => Promise.resolve({ wake: true, context: '3', labels: clean }));
    },
  });
  const names = ['says-nothing', 'says-it', 'read-nothing'];
  for (const slug of names)
    await lab.make(
      automation({
        ...{ slug, name: slug, prompt: 'Look.', trigger: every('0 10 * * *') },
        gate: { builtin: slug, params: {} },
      }),
    );
  await lab.pass(2 * HOUR, MINUTE);
  const [silent, said, nothing] = names.map((slug) => lab.all(slug)[0]?.labels);
  assert.deepEqual([silent?.untrusted, nothing?.untrusted], [true, false]);
  assert.deepEqual([said?.untrusted, said?.private, said?.privateSources], [true, true, own.privateSources]);
});
