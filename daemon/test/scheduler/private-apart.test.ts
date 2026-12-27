import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type {
  AutomationRef,
  BotRecipe,
  Json,
  MandateChangeAnswer,
  MandateDraft,
  MandatesAnswer,
  PolicyPendingAnswer,
} from '@xinu/proto';
import { todayOf } from '../../src/attention/today.ts';
import { Visibility } from '../../src/gateway/private.ts';
import { morningCard } from '../../src/scheduler/attention.ts';
import type { Automation } from '../../src/scheduler/automation.ts';
import { DEVICE_REMOVED } from '../../src/scheduler/rows.ts';
import { endLeft } from '../../src/scheduler/left-behind.ts';
import type { Asked } from '../../src/scheduler/versions.ts';
import type { OpenedStore } from '../../src/store/index.ts';
import { WHY, automation, every } from '../support/automations.ts';
import type { FakeDevices } from '../support/devices.ts';
import { rest } from '../support/engine-start.ts';
import { signSheet } from '../support/mandates.ts';
import { confirm } from '../support/policy-changes.ts';
import { DAY, HOUR, MINUTE, id, jobMandate, schedulerLab, tells } from '../support/scheduler-lab.ts';
import { untilStopped } from '../support/scripted-worker.ts';
import { NO_LABELS, codeIs } from '../support/temp-store.ts';

const LOOKS = { language: 'sh', source: 'look' } as const;
const NOON = every('0 12 * * *');
const named = (slug: string, more: Partial<Automation> = { script: LOOKS }): Automation =>
  automation({ name: `The ${slug}`, slug, trigger: NOON, ...more });
const thinks = { prompt: 'Look for it.', why: WHY };

/** A phone and a Mac with a private talk each, and one talk that both of them see. */
async function start(t: TestContext) {
  const lab = await schedulerLab(t);
  const { b } = lab;
  const mac = b.device('A Mac');
  const store = (): OpenedStore => b.f.store ?? assert.fail('it has not begun');
  const talk = (privateTo: string | null): string => {
    const thread = b.thread('personal');
    b.tx((x) => x.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([privateTo, thread]));
    return thread;
  };
  const from = (threadId: string): Partial<Asked> => ({ by: 'bot', provenance: 'bot', threadId });
  const [open, own, theirs] = [talk(null), talk(b.phone.deviceId), talk(mac.deviceId)];
  return {
    ...{ lab, b, mac, open, own, theirs, talk, from },
    causes: (slug: string): string[] => lab.stored(slug).holds.map((h) => h.cause),
    /** For whom the cards with these words are, the oldest first. Null: for all. */
    cards: (kind: string, words: string, state = '%'): unknown[] =>
      b
        .read((r) =>
          r
            .prepare(
              `SELECT h.private_to AS whose FROM cards c JOIN threads h ON h.id = c.thread_id
               WHERE c.kind = ? AND instr(c.body, ?) > 0 AND c.state LIKE ? ORDER BY c.rowid`,
            )
            .all([kind, words, state]),
        )
        .map((c) => c['whose']),
    heard: (deviceId: string): string =>
      JSON.stringify(
        b.read((r) => {
          const seen = new Visibility(r, deviceId);
          return store()
            .readEvents({ after: 0, limit: 100_000 })
            .filter((e) => seen.event(e));
        }),
      ),
    remove: async (deviceId: string): Promise<void> => {
      (b.port('devices') as unknown as FakeDevices).revoke(deviceId);
      await rest();
    },
    /** What the button of the card does, by a device that is left. */
    end: (): void =>
      b.tx((x) =>
        endLeft(
          x,
          { versions: lab.versions, mandates: () => b.port('mandates'), cancel: () => undefined },
          b.phone.deviceId,
        ),
      ),
    mandate: (mandateId: string): unknown =>
      b.read((r) => r.prepare('SELECT state FROM mandates WHERE id = ?').get([mandateId]))?.['state'],
    /** In force, with the yes of this mandate. */
    under: async (a: Automation, mandateId: string, threadId: string): Promise<void> => {
      const made = lab.propose(a, from(threadId));
      const why = { by: 'mandate', mandateId, grantId: 'grn_1' } as const;
      b.tx((x) => lab.versions.install(x, id(a.slug), made.version, why));
      await rest();
    },
  };
}

test('apart.files: no bot lists, reads or gives away the file of private work in a talk that others see', async (t) => {
  const { lab, b, open, own, from } = await start(t);
  await b.made('ada', { spaces: ['personal'] });
  for (const bot of ['primary', 'ada']) {
    await lab.make(named('gift'), { ...from(own), bot });
    await lab.make(named('tide'), { ...from(open), bot });
  }
  const seenIn = async (thread: string, bot: string) => {
    const w = await b.atWork({ thread });
    const { said } = await b.result(w, 'read', { bot });
    const read = async (slug: string): Promise<string> =>
      JSON.stringify((await b.result(w, 'read', { bot, path: `automations/${slug}/automation.json` })).said);
    const given = await b.admin(w, 'export', { bot });
    const recipe = JSON.parse(
      readFileSync(join(b.f.dir.root, 'workspaces', w.run.id, 'files', given.path), 'utf8'),
    ) as BotRecipe;
    return { w, read, recipe, files: JSON.stringify(said), left: JSON.stringify(given.removed) };
  };
  for (const bot of ['primary', 'ada']) {
    const all = await seenIn(own, bot);
    assert.match(all.files, /automations\/gift\//, bot);
    assert.match(await all.read('gift'), /The gift/, bot);
    assert.match(JSON.stringify(all.recipe), /The gift/, bot);
    await all.w.end();

    const some = await seenIn(open, bot);
    assert.match(some.files, /automations\/tide\//, bot);
    assert.doesNotMatch(some.files, /gift/, `${bot} lists it`);
    assert.match(await some.read('tide'), /The tide/, bot);
    await assert.rejects(some.read('gift'), codeIs('not_found'), `${bot} reads it`);
    assert.match(JSON.stringify(some.recipe), /The tide/, bot);
    assert.doesNotMatch(JSON.stringify(some.recipe), /gift/, `${bot} gives it away`);
    assert.equal(some.left, all.left, 'and nothing says that something is left out');
    await some.w.end();
  }
});

test('apart.name: a talk writes over nothing that it may not know of, and is not told what is there', async (t) => {
  const { lab, b, open, own, theirs, from } = await start(t);
  await lab.make(named('gift'), from(own));
  const before = b.text('bots/primary/automations/gift/automation.json');
  for (const thread of [open, theirs])
    for (const more of [{ script: { ...LOOKS, source: 'look elsewhere' } }, thinks])
      assert.throws(
        () => lab.propose(named('gift', more), from(thread)),
        (e: Error) => codeIs('conflict')(e) && !/gift|private/i.test(e.message),
      );
  assert.equal(b.text('bots/primary/automations/gift/automation.json'), before);
  assert.equal(lab.stored('gift').version, 1);
  assert.equal(lab.propose(named('gift', thinks), from(own)).free, false, 'its own talk goes on with it');
});

test('apart.stops: with its device all private work ends at once: a script, a run and what waits', async (t) => {
  const { lab, b, mac, open, theirs, from, causes, remove } = await start(t);
  lab.scripts.answer = () => new Promise(() => undefined);
  b.worker.usual = untilStopped;
  await lab.make(named('gift'), from(theirs));
  await lab.make(named('tide'), from(open));
  await lab.make(named('boat', thinks), from(theirs));
  await lab.make(named('news', thinks), from(open));
  await lab.pass(3 * HOUR + MINUTE, HOUR);
  const run = (slug: string): unknown =>
    b
      .read((r) => r.prepare('SELECT state, state_reason FROM runs WHERE automation = ?').all([slug]))
      .map((x) => [x['state'], x['state_reason']]);
  assert.deepEqual([lab.states('gift'), lab.states('tide')], [['due'], ['due']]);
  assert.deepEqual([run('boat'), run('news')], [[['running', null]], [['running', null]]]);

  await remove(mac.deviceId);
  assert.deepEqual(
    lab.all('gift').map((o) => [o.state, o.reason]),
    [['skipped', DEVICE_REMOVED]],
    'its script',
  );
  assert.deepEqual(run('boat'), [['cancelled', DEVICE_REMOVED]], 'its run');
  assert.deepEqual([lab.states('tide'), run('news')], [['due'], [['running', null]]], 'shared work goes on');
  assert.deepEqual(
    [causes('gift'), causes('boat'), causes('tide')],
    [[DEVICE_REMOVED], [DEVICE_REMOVED], []],
  );
  const begun = lab.scripts.seen.length;
  await lab.pass(DAY, HOUR);
  assert.ok(lab.scripts.seen.slice(begun).every((j) => j.input.automation !== 'gift'));
  assert.equal((run('boat') as unknown[]).length, 1);
});

test('apart.stops_late: what was at work when the device went ends at the next start, too', async (t) => {
  const { lab, b, mac, theirs, open, from } = await start(t);
  b.worker.usual = untilStopped;
  await lab.make(named('boat', thinks), from(theirs));
  await lab.make(named('news', thinks), from(open));
  await lab.pass(3 * HOUR + MINUTE, HOUR);
  const said = b.say(theirs, 'Look for the boat.');
  await rest();
  // As a restore does it: nothing of the scheduler runs while the device goes.
  await b.crash((db) => db.prepare("UPDATE devices SET state = 'revoked' WHERE id = ?").run(mac.deviceId));
  await rest();
  const state = (where: string, of: string): unknown =>
    b.read((r) => r.prepare(`SELECT state FROM runs WHERE ${where} = ?`).get([of]))?.['state'];
  assert.equal(state('automation', 'boat'), 'cancelled');
  assert.equal(state('id', said), 'cancelled', 'what was asked for in the talk itself');
  assert.notEqual(state('automation', 'news'), 'cancelled');
});

test('apart.mandate: a private talk makes one of its own of a shared mandate, and the end of its work leaves the shared one', async (t) => {
  const { lab, b, mac, theirs, open, under, remove, end, mandate } = await start(t);
  // The phone signs it, so it does not rest with the Mac that goes.
  const shared = await jobMandate(lab, 'news', 30);
  await under(named('news', thinks), shared, open);
  await under(named('ring', thinks), shared, theirs);
  const mandates = b.port('mandates');
  const change = async (draft: Partial<MandateDraft>): Promise<string> => {
    const w = await b.atWork({ thread: theirs });
    const { pendingId } = b.tx((x) =>
      mandates.propose(
        x,
        { bot: 'primary', space: 'personal', mandateId: shared, ...draft },
        {
          ...{ bot: 'primary', runId: w.run.id, threadId: theirs, source: 'It asked in a chat' },
          labels: NO_LABELS,
        },
      ),
    );
    const { waiting } = await b.route<MandatesAnswer>('GET /mandates', {}, b.context(mac));
    const offer = waiting.find((x) => x.pendingId === pendingId) ?? assert.fail('it does not wait');
    const selections = [signSheet(mac, offer, { now: b.clock.now() })];
    const answer = await b.route<{ mandates: MandateChangeAnswer[] }>(
      'POST /mandates/confirm',
      {
        body: { clientOpId: `op-${pendingId}`, selections },
      },
      b.context(mac),
    );
    await w.end();
    return answer.mandates[0]?.mandateId ?? assert.fail('nothing was signed');
  };
  const ring = await change({ purpose: 'Finds the ring.' });
  assert.notEqual(ring, shared);
  assert.equal(await change({ purpose: 'Finds the ring and the box.' }), ring, 'and goes on with that');
  const purposes = async (by = mac): Promise<string[]> =>
    (await b.route<MandatesAnswer>('GET /mandates', {}, b.context(by))).mandates.map((m) => m.purpose);
  assert.deepEqual((await purposes()).toSorted(), ['Finds the ring and the box.', 'Looks after the shop.']);
  assert.deepEqual(
    [lab.stored('news').mandateId, lab.stored('ring').mandateId],
    [shared, ring],
    'each work stands under its own',
  );
  await lab.make(named('tide'), { threadId: open });
  assert.throws(
    () => b.tx((x) => mandates.bind(x, { automation: id('tide') }, ring)),
    codeIs('not_found'),
    'shared work is not put under a private one',
  );

  assert.deepEqual(await purposes(b.phone), ['Looks after the shop.']);
  await remove(mac.deviceId);
  end();
  assert.deepEqual([mandate(shared), mandate(ring)], ['in_force', 'stopped']);
  const news = lab.stored('news');
  assert.deepEqual([news.enabled, news.holds], [true, []]);
  assert.throws(() => lab.stored('ring'));
});

test('apart.mandate_left: one that shared work stands on is never ended with a device, and one alone raises the card', async (t) => {
  const { lab, b, mac, open, under, remove, end, mandate, cards } = await start(t);
  const [news, alone] = [await jobMandate(lab, 'news', 30), await jobMandate(lab, 'gift', 30)];
  await under(named('news', thinks), news, open);
  // As an older version left it.
  b.tx((x) => x.prepare('UPDATE mandates SET private_to = ?').run([mac.deviceId]));
  await remove(mac.deviceId);
  assert.deepEqual(cards('notice', 'still counts', 'open'), [null]);
  assert.doesNotMatch(lab.notices('private_work_paused').join(), /gift|shop/i);
  await b.crash();
  assert.equal(lab.notices('private_work_paused').length, 1, 'and once');
  assert.deepEqual([lab.stored('news').holds, mandate(news)], [[], 'in_force']);
  end();
  assert.deepEqual([mandate(news), mandate(alone)], ['in_force', 'stopped']);
  await b.crash();
  assert.equal(lab.notices('private_work_paused').length, 1, 'nothing is left to tell');
});

test('apart.morning: each audience has a morning card of its own, and is not told of another one', async (t) => {
  const { lab, b, open, own, theirs, from } = await start(t);
  const brief = (slug: string, hour: number) =>
    named(slug, { ...thinks, brief: true, trigger: every(`0 ${hour} * * *`) });
  await lab.make(brief('dawn', 6), from(own));
  await lab.make(brief('morning', 7), from(open));
  await lab.make(brief('early', 8), from(theirs));
  assert.throws(
    () => lab.propose(brief('second', 9), from(open)),
    /primary\/morning is the morning card already/,
  );
  assert.throws(
    () => lab.propose(brief('second', 9), from(own)),
    /primary\/dawn is the morning card already/,
  );
  const shown = b.read((r) => morningCard(b.port('triggerHost').p, r));
  assert.equal(shown?.slug, 'morning', 'what waits for the morning waits for the one that all of them see');
  b.tx((x) => lab.versions.disable(x, id('morning')));
  assert.equal(
    b.read((r) => morningCard(b.port('triggerHost').p, r)),
    null,
  );
});

test('apart.rights: a change of a bot names private work on its own device alone, and signed elsewhere it asks again there', async (t) => {
  const { lab, b, mac, own, open, from, cards } = await start(t);
  await lab.make(named('gift', thinks), from(own));
  await lab.make(named('tide', thinks), from(open));
  const stage = (by = b.phone): Promise<PolicyPendingAnswer> =>
    b.route(
      'POST /policy/pending',
      { body: { items: [{ kind: 'bot_permission', key: 'primary.mode', value: 'read_only' }] } },
      b.context(by),
    );
  const slugs = (a: { automations?: AutomationRef[] }): string[] =>
    (a.automations ?? []).map((x) => x.slug).toSorted();
  const mine = await stage();
  assert.deepEqual(slugs(mine), ['gift', 'tide']);
  const waits = await stage(mac);
  assert.deepEqual(slugs(waits), ['tide']);
  const listed = async (by: typeof mac): Promise<string> =>
    JSON.stringify((await b.route<{ pending: Json }>('GET /policy', {}, b.context(by))).pending);
  assert.match(await listed(b.phone), /"slug":"gift"/);
  assert.doesNotMatch(await listed(mac), /gift/);

  const gift = (mine.automations ?? []).filter((a) => a.slug === 'gift') as unknown as Json;
  await assert.rejects(confirm(b, waits, { automations: gift }, mac), codeIs('conflict'));
  await confirm(b, waits, { automations: (waits.automations ?? []) as unknown as Json }, mac);
  await lab.pass(3 * HOUR + MINUTE, HOUR);
  assert.deepEqual(lab.states('gift'), ['skipped'], 'nobody signed it again');
  assert.deepEqual([...new Set(cards('notice', 'The gift'))], [b.phone.deviceId]);
});

test('apart.page: the page of a bot, a limit that is reached and what was done today name no private work to another device', async (t) => {
  const { lab, b, mac, own, open, from, heard } = await start(t);
  b.worker.usual = tells();
  await lab.make(named('gift'), from(own));
  await lab.make(named('tide'), from(open));
  const page = async (by: typeof mac): Promise<string> =>
    JSON.stringify(await b.route('GET /bots/{slug}', { params: { slug: 'primary' } }, b.context(by)));
  assert.match(await page(b.phone), /automations\/gift\//);
  assert.match(await page(mac), /automations\/tide\//);
  assert.doesNotMatch(await page(mac), /gift/);

  b.tx((x) => {
    for (const slug of ['gift', 'tide'])
      x.append({
        type: 'budget.reached',
        payload: {
          limit: 'automation',
          scope: `automation:primary/${slug}:2027-01-18`,
          spent: 2,
          ceiling: 1,
        },
      });
  });
  assert.match(heard(b.phone.deviceId), /automation:primary\/gift/);
  assert.match(heard(mac.deviceId), /automation:primary\/tide/);
  assert.doesNotMatch(heard(mac.deviceId), /automation:primary\/gift/);

  lab.scripts.answer = () => ({ result: 'report', text: 'It is there again.' });
  await lab.pass(3 * HOUR + MINUTE, HOUR);
  // Where it only wrote into its list, no talk of its own was made.
  b.tx((x) => x.prepare('UPDATE automations SET thread_id = NULL').run());
  const brief = await b.port('brief').compose();
  const done = (deviceId: string): unknown =>
    b
      .read((r) =>
        todayOf(r, {
          ...{ now: b.clock.now(), seen: new Visibility(r, deviceId), brief },
          ...{ reminders: b.port('reminders'), failed: () => undefined },
        }),
      )
      .parts.find((p) => p.name === 'done')?.rows[0]?.title;
  assert.equal(done(b.phone.deviceId), '2 pieces of work were done by itself today');
  assert.equal(done(mac.deviceId), 'One piece of work was done by itself today');
});
