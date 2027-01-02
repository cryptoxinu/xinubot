import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { recipeOf } from '../../src/bots/recipe-export.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import { type Automation, automationText, fileOf } from '../../src/scheduler/automation.ts';
import { formOf } from '../../src/scheduler/forms.ts';
import { registerJob } from '../../src/scheduler/registries.ts';
import { findAutomation, occurrencesWhere } from '../../src/scheduler/rows.ts';
import { FOLLOW, automationOf } from '../../src/sheet-links/starts.ts';
import { automation } from '../support/automations.ts';
import { DAY, HOUR, MINUTE } from '../support/scheduler-lab.ts';
import { NO_LABELS, codeIs } from '../support/temp-store.ts';
import { Feed, triggersLab } from '../support/triggers-lab.ts';

const LINK = { link: 'personal/pipeline' };
const OURS = automationOf({ space: 'personal', collection: 'pipeline' });
const { slug } = OURS;

/** The scheduler with the job of a link and its source. What the owner has asked for is said by the test. */
async function lab(t: TestContext) {
  const feed = new Feed();
  /** What the owner has asked for, and the automation that code makes for it. */
  const wanted = new Map<string, Automation>([[LINK.link, OURS]]);
  const made = (params: JsonObject): Automation | null => wanted.get(params['link'] as string) ?? null;
  const ran: JsonObject[] = [];
  const x = await triggersLab(
    t,
    { 'registered:sheet': feed },
    {
      wire() {
        const runs = (_: unknown, params: JsonObject) => {
          ran.push(params);
          return Promise.resolve({ result: 'nothing' as const });
        };
        registerJob(FOLLOW, runs, { made: (_, params) => made(params) });
        registerJob('another', runs, { made: (_, params) => made(params) });
      },
    },
  );
  const jobs = () => x.b.port('ownJobs');
  let n = 0;
  return {
    ...{ x, feed, wanted, ran, jobs },
    begin: (isAsked: boolean, params: JsonObject = LINK, runner = FOLLOW, bot?: string): void =>
      x.b.tx((tx) => jobs().begin(tx, runner, params, { isAsked, ...(bot === undefined ? {} : { bot }) })),
    why: () => x.b.read((r) => jobs().why(r, slug)),
    /** The sheet is another one. How often the job has run for it. */
    changes: async (): Promise<number> => {
      const { length } = ran;
      feed.add(`k${++n}`);
      await x.tell('registered:sheet');
      await x.pass(20 * MINUTE, MINUTE);
      return ran.length - length;
    },
    file: (): string | null => x.b.text(fileOf({ bot: 'primary', slug })),
    /** A file of the owner's in `home/`, or one that came with an import. */
    lays(text: string, o: { bot?: string; origin?: 'owner' | 'imported'; signed?: true } = {}): void {
      x.b.tx((tx) =>
        x.b.port('homeRepo').commitIn(tx, {
          ...{ verb: 'edit', files: [{ path: fileOf({ bot: o.bot ?? 'primary', slug }), text }] },
          ...{ origin: o.origin ?? 'owner', actor: { kind: 'owner', deviceId: x.b.phone.deviceId } },
          ...(o.signed === undefined
            ? {}
            : { signed: { body: '{}', keyId: 'key_1', signature: '', diff: '' } }),
        }),
      );
    },
  };
}

test('own_job.right: it runs without a signature for as long as the owner wants what it was made for', async (t) => {
  const { x, wanted, begin, changes, why } = await lab(t);
  begin(true);
  assert.equal(x.b.proposals('automation').length, 0, 'nobody is asked');
  assert.equal(await changes(), 1);
  assert.deepEqual(x.states(slug), ['nothing_to_do']);

  // The link has ended, and its automation is still there, as after a crash in between.
  wanted.clear();
  assert.equal(await changes(), 0);
  assert.equal(why(), 'What it was made for has ended.');
  assert.throws(() => begin(true), codeIs('conflict'));
  assert.deepEqual(x.notices(), [], 'whatever it serves says it, and nobody else');

  // Code would make another one now, so the one that is there has no right any more.
  wanted.set(LINK.link, { ...OURS, name: 'Pipeline follows another sheet' });
  assert.equal(await changes(), 0);
  wanted.set(LINK.link, OURS);
  await x.pass(HOUR, MINUTE);
  assert.equal(why(), null);
});

test('own_job.closed_list: another job is not made so, and neither is one with money for a model', async (t) => {
  const { x, wanted, begin } = await lab(t);
  const other = { ...OURS, slug: 'other', job: { runner: 'another', params: LINK } };
  wanted.set(LINK.link, other);
  assert.throws(() => begin(true, LINK, 'another'), codeIs('conflict'));
  assert.equal(x.propose(other).free, false, 'the owner signs it, as any other');
  wanted.set(LINK.link, { ...OURS, budget: { perRunMicro: 1000, perDayMicro: 1000 } });
  assert.throws(() => begin(true), codeIs('conflict'));

  assert.deepEqual(
    [OURS.tools, OURS.budget, OURS.prompt, OURS.gate, OURS.delivery.notify, formOf(OURS, 'primary')],
    [[], { perRunMicro: 0, perDayMicro: 0 }, undefined, undefined, 'log', 'code'],
  );
});

test('own_job.look_alike: one that looks the same gets no right, whoever brings it', async (t) => {
  const l = await lab(t);
  const { x } = l;
  for (const by of ['owner', 'bot'] as const)
    assert.throws(() => x.propose(OURS, { by, provenance: 'system' }), codeIs('invalid_argument'), by);
  await assert.rejects(
    x.b.route('PUT /automations/{bot}/{slug}', {
      ...{ params: { bot: 'primary', slug }, body: { automation: OURS as never, clientOpId: 'op' } },
    }),
    codeIs('invalid_argument'),
  );
  for (const origin of ['owner', 'imported'] as const) {
    l.lays(automationText(OURS), { origin });
    assert.equal(await l.changes(), 0, origin);
    const s = x.stored(slug);
    assert.deepEqual([s.enabled, s.approvedVersion], [false, null], origin);
    // The signature of the owner starts nothing that code has not made.
    const sheet = x.b.read((r) => x.versions.againSheet(r, s));
    assert.ok(sheet);
    await assert.rejects(x.sign({ ref: sheet.ref } as never), codeIs('approval_mismatch'), origin);
    x.b.tx((tx) => x.versions.remove(tx, s, { bot: 'primary', by: 'owner', labels: NO_LABELS }));
  }
  // Beside the true one it changes nothing.
  await x.putBots('ada');
  l.begin(true);
  l.lays(automationText(OURS), { bot: 'ada' });
  assert.equal(await l.changes(), 1);
  assert.deepEqual(
    x.b.read((r) => occurrencesWhere(r, 'automation = ?', [slug])).map((o) => o.bot),
    ['primary'],
  );
});

test('own_job.edited: its file changed by hand stops it, signed or not, and the owner sets it right with one word', async (t) => {
  const l = await lab(t);
  l.begin(true);
  const own = l.file() ?? assert.fail('it has no file');
  const loud = automationText({ ...OURS, priority: 'high' });
  for (const signed of [undefined, true] as const) {
    l.lays(loud, signed === undefined ? {} : { signed });
    assert.equal(await l.changes(), 0, String(signed));
    assert.notEqual(l.why(), null);
    l.begin(false);
    assert.notEqual(l.why(), null, 'nothing sets it right by itself');
    l.begin(true);
    assert.deepEqual([l.file(), l.why()], [own, null]);
    assert.equal(await l.changes(), 1);
  }
  // Nobody else puts another in its place under its name.
  assert.throws(() => l.x.propose(automation({ slug })), codeIs('invalid_argument'));
});

test('own_job.stopped: a pause, a switch and a restore hold until the owner says so, and then it looks once', async (t) => {
  const l = await lab(t);
  const { x } = l;
  l.begin(true);
  const state = (body: string) =>
    x.b.route('POST /automations/{bot}/{slug}/state', {
      ...{ params: { bot: 'primary', slug }, body: { state: body, clientOpId: `op-${body}` } },
    });
  const stops: [string, () => unknown][] = [
    ['pause', () => state('pause')],
    ['disable', () => state('disable')],
    ['restore', () => x.b.tx((tx) => x.b.port('holds').add(tx, { bot: 'primary', slug }, 'restore'))],
  ];
  for (const [what, stop] of stops) {
    await stop();
    assert.notEqual(l.why(), null, what);
    assert.equal(await l.changes(), 0, what);
    l.begin(false);
    assert.notEqual(l.why(), null, `${what}: nothing starts it again by itself`);
    l.begin(true);
    assert.equal(l.why(), null, what);
    assert.equal(await l.changes(), 1, what);
  }
  assert.deepEqual(x.notices(), [], 'the card of the tracker says it');

  // In the list the owner signs it on again, and that gives it no other right than it had.
  await state('disable');
  const again = x.b.read((r) => x.versions.againSheet(r, x.stored(slug)));
  assert.ok(again);
  await x.sign({ ref: again.ref } as never);
  assert.deepEqual([l.why(), x.stored(slug).authority], [null, { by: 'free' }]);
  assert.equal(await l.changes(), 1);
  l.wanted.clear();
  assert.equal(await l.changes(), 0);
});

test('own_job.bot: when its bot has gone it goes on with another that works there', async (t) => {
  const l = await lab(t);
  const { x } = l;
  await x.putBots('ada');
  l.begin(true, LINK, FOLLOW, 'ada');
  const at = (bot: string) => x.b.read((r) => findAutomation(r, { bot, slug }));
  assert.ok(at('ada'));
  await x.b.right('ada.spaces', ['work']);
  assert.notEqual(l.why(), null);
  l.begin(false);
  assert.deepEqual([at('ada'), at('primary')?.enabled, l.why()], [null, true, null]);
  assert.equal(await l.changes(), 1);
  x.b.tx((tx) => l.jobs().end(tx, slug));
  assert.deepEqual([at('primary'), l.file()], [null, null]);
  assert.equal(await l.changes(), 0);
  await x.pass(DAY, HOUR);
  assert.deepEqual(x.notices(), []);
});

test('own_job.export: a bot that is handed on takes none of them along, and nothing is said to be missing', async (t) => {
  const l = await lab(t);
  l.begin(true);
  const { b } = l.x;
  const { recipe, removed } = b.read((r) => {
    const bot = b.port('roster').find(r, 'primary') ?? assert.fail();
    const view = b.port('homeRepo').view(r) ?? assert.fail();
    const redactor = new PatternRedactor();
    return recipeOf(r, {
      mayHear: () => true,
      bot,
      space: 'personal',
      view,
      includeNotes: false,
      now: b.clock.now(),
      redactor,
    });
  });
  assert.deepEqual([recipe.automations, removed.filter((x) => x.kind === 'unreadable')], [[], []]);
});

test('own_job.put: a new version goes on with what is there, and one that the owner stopped goes on standing', async (t) => {
  const { x, jobs, changes } = await lab(t);
  const id = { bot: 'primary', slug };
  const put = (isAsked: boolean): void =>
    x.b.tx((tx) => jobs().put(tx, FOLLOW, LINK, { isAsked, bot: 'primary' }));
  const row = () => x.b.read((r) => findAutomation(r, id));
  put(true);
  assert.equal(await changes(), 1);
  assert.equal(
    x.b.read((r) => jobs().whyOf(r, id)),
    null,
  );
  const made = row()?.createdAt;
  put(false);
  assert.equal(row()?.createdAt, made, 'the same again changes nothing');

  x.b.tx((tx) => jobs().halt(tx, id));
  assert.equal(await changes(), 0);
  put(false);
  assert.equal(row()?.enabled, false, 'nobody has asked for it');
  put(true);
  assert.equal(row()?.enabled, true);
  assert.ok((await changes()) > 0);

  x.b.tx((tx) => jobs().drop(tx, id));
  assert.equal(row(), null);
  assert.match(x.b.read((r) => jobs().whyOf(r, id)) ?? '', /not there/);
});
