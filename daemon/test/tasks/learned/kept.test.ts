import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { LARKWING } from '../../../../tools/fixtures/travel-sites/sites.ts';
import { XinuError } from '../../../src/errors.ts';
import { idMaker } from '../../../src/ids.ts';
import type { Clock } from '../../../src/ports.ts';
import { HomeSkills } from '../../../src/skills/home-source.ts';
import { putOffers } from '../../../src/tasks/compare/store.ts';
import { StepBook, stepsAt, stepsFile } from '../../../src/tasks/learned/book.ts';
import type { LearnedStep } from '../../../src/tasks/learned/types.ts';
import { requireInBounds } from '../../../src/tasks/learned/bounds.ts';
import { closeShapes } from '../../../src/tasks/learned/shape.ts';
import type { SiteSource } from '../../../src/tasks/lookup/desk.ts';
import { taskRunsOf } from '../../../src/tasks/pick/runs.ts';
import type { TaskJson } from '../../../src/tasks/schema/types.ts';
import { noteOf } from '../../../src/tasks/sheet.ts';
import { finished } from '../../support/finished-run.ts';
import { decidesBy, teachDay } from '../../support/teach-day.ts';
import { TEACHES, TRIP } from '../../support/travel-day.ts';

// The learned steps in the folder of a task, through a running daemon: whose they are, and what never changes with them.

const ORIGIN = `https://${LARKWING}`;
const FOLDER = 'bots/primary/skills/trip-search';
const FILE = stepsFile(FOLDER, ORIGIN);
const TASK_FILE = `${FOLDER}/task.json`;
/** Where it is once all bots have it. */
const SHARED = 'skills/trip-search';
const way = (field: string): LearnedStep[] => [
  { do: 'open', path: '/' },
  { do: 'find', ref: 'c1', role: 'textbox', label: field },
  { do: 'type', ref: 'c1', input: 'place' },
  { do: 'read', into: 'Flights', rowRole: 'listitem', cells: { total: { label: 'Total' } } },
];

async function taught(t: TestContext) {
  const d = await teachDay(t, {
    writes: () => TRIP,
    chat: decidesBy((words) => (words.startsWith('When I give you') ? { as: 'task' } : null)),
  });
  const thread = await d.thread();
  assert.equal(await d.ask(thread, TEACHES), 'succeeded', d.lines.slice(-8).join(''));
  const home = d.host.port('homeRepo');
  const { clock } = d.host;
  const newId = idMaker(clock);
  const book = new StepBook({ clock, home: () => home });
  const task = (): TaskJson => {
    const text = d.file(TASK_FILE) ?? d.file(`${SHARED}/task.json`) ?? assert.fail('there is no task');
    return JSON.parse(text) as TaskJson;
  };
  const source = (): SiteSource => {
    const s = task().sources.find((x) => x.origin === ORIGIN) ?? assert.fail('no such place');
    return { ...s, origin: ORIGIN };
  };
  /** A run of the task, so many milliseconds from now, with these prices at the place. */
  const run = (at: number, prices: string[], bot = 'primary'): string =>
    d.store.tx((tx) => {
      const id = finished(newId, tx, { bot });
      const why = prices.length === 0 ? { why: 'nothing_found' } : {};
      const plan: JsonObject = {
        ...{ inputs: [{ name: 'place', value: 'Lisbon', from: 'message' }], missing: [], steps: [] },
        sources: [{ id: source().id, state: 'read', rows: prices.length, ...why }],
        look: { used: {}, over: [] },
      };
      const now = clock.now() + at;
      tx.prepare(
        "INSERT INTO task_runs (id, run_id, bot, task, version, rev, plan, created_at) VALUES (?, ?, ?, ?, '', 1, ?, ?)",
      ).run([newId('trn'), id, bot, task().id, JSON.stringify(plan), now]);
      putOffers(
        tx,
        d.host.port('blobs'),
        prices.map((total) => ({
          ...{ id: newId('ofr'), runId: id, source: source().id, account: null, seenAt: now },
          ...{ kind: 'Flights', fields: { total }, freshUntil: now + 60_000 },
        })),
        now,
      );
      return id;
    });
  const at = (r: Parameters<typeof taskRunsOf>[0], runId: string) => {
    const [row] = taskRunsOf(r, runId);
    return { row: row ?? assert.fail('no such run'), task: task(), source: source() };
  };
  return {
    ...{ ...d, thread, home, book, task, run, source },
    learns: (runId: string, field: string, origin = ORIGIN): void => {
      d.store.tx((tx) => {
        book.keep(tx, at(tx, runId), { origin, steps: way(field) });
      });
    },
    misses: (runId: string, isMissed = true): void => {
      d.store.tx((tx) => {
        book.missed(tx, at(tx, runId), isMissed);
      });
    },
    /** `later`: so many days from now. */
    usable: (runId: string, later = 0): string | null =>
      d.store.readTx((r) => {
        const then = { now: () => clock.now() + later * 86_400_000 } as Clock;
        const found = new StepBook({ clock: then, home: () => home })
          .usable(r, at(r, runId))
          ?.steps.find((s) => s.do === 'find');
        return found?.do === 'find' ? found.label : null;
      }),
    closes: (runId: string): string[] => d.store.tx((tx) => closeShapes(tx, home, runId)),
    device: { kind: 'owner', deviceId: String(d.rows('SELECT id FROM devices LIMIT 1')[0]?.['id']) } as const,
  };
}

test('learned.proved_here: steps hold only as code has proved them here, and a hand in the file ends that', async (t) => {
  const d = await taught(t);
  const run = d.run(0, ['241 EUR']);
  assert.equal(d.usable(run), null);
  d.learns(run, 'Where to');
  assert.equal(d.usable(run), 'Where to');
  const proved = d.file(FILE) ?? assert.fail('no file');
  assert.ok(!proved.includes('Lisbon') && !proved.includes('241'), 'neither a value nor a price is kept');

  // The same file with one name changed: it still says that it was proved, and nobody did.
  const other = proved.replace('Where to', 'Mail of the owner');
  await d.home.commit({
    ...{ verb: 'edit', actor: d.device, origin: 'owner', files: [{ path: FILE, text: other }] },
  });
  assert.equal(d.usable(run), null);
  // Back to what code has proved.
  await d.home.commit({
    ...{ verb: 'edit', actor: d.device, origin: 'owner', files: [{ path: FILE, text: proved }] },
  });
  assert.equal(d.usable(run), 'Where to');
  // A file that is no list of steps is as none.
  await d.home.commit({
    ...{ verb: 'edit', actor: d.device, origin: 'owner', files: [{ path: FILE, text: '{"do":"script"}' }] },
  });
  assert.equal(d.usable(run), null);
});

test('learned.origin: the file says at which origin the way was proved, and only the site of the task has one', async (t) => {
  const d = await taught(t);
  const run = d.run(0, ['241 EUR']);
  const originOf = (): string | undefined => {
    const home = d.store.readTx((r) => d.home.view(r));
    return stepsAt(home, FOLDER, ORIGIN)?.origin;
  };
  d.learns(run, 'Where to', `https://www.${LARKWING}`);
  assert.equal(originOf(), `https://www.${LARKWING}`);
  assert.equal(d.usable(run), 'Where to', 'the page tells whether it is still that one');
  d.learns(run, 'Where to', 'https://partner.example');
  assert.deepEqual([originOf(), d.usable(run)], [undefined, null]);
});

test('learned.two_a_week: after two new ways within a week no more are learned, and the place wants a look', async (t) => {
  const d = await taught(t);
  const [first, second, third, fourth] = [0, 1, 2, 3].map((n) => d.run(n, ['241 EUR']));
  assert.ok(first && second && third && fourth);
  const now = <T>(run: string, of: (at: { may: boolean; look: boolean }) => T): T =>
    d.store.readTx((r) => {
      const [row] = taskRunsOf(r, run);
      const at = { row: row ?? assert.fail(), task: d.task(), source: d.source() };
      return of({ may: d.book.mayLearn(r, at), look: d.book.needsLook(r, at) });
    });
  d.learns(first, 'Where to');
  assert.ok(
    now(first, (x) => x.may),
    'the first way of a place mends nothing',
  );
  d.learns(second, 'Destination');
  assert.ok(!now(second, (x) => x.may), 'one in a run');
  assert.ok(now(third, (x) => x.may && !x.look));
  d.learns(third, 'City');
  assert.ok(!now(fourth, (x) => x.may), 'two in a week');
  d.store.tx((tx) => {
    const [row] = taskRunsOf(tx, fourth);
    d.book.missed(tx, { row: row ?? assert.fail(), task: d.task(), source: d.source() }, true);
  });
  assert.ok(now(fourth, (x) => x.look));
  assert.equal(d.usable(fourth), null, 'once they have led nowhere in a run, a model does the rest of it');
});

test('learned.for_code_alone: no bot loads the steps with its skill, and the history of the task tells of them', async (t) => {
  const d = await taught(t);
  const taughtAs = d.store.readTx((r) => d.home.lastChange(r, TASK_FILE)?.changeId);
  const run = d.run(0, ['241 EUR']);
  const skills = new HomeSkills('bot', { home: () => d.home, store: () => d.store });
  const skill = async () => {
    const all = await skills.list('primary');
    return all.find((s) => s.name === 'trip-search') ?? assert.fail(JSON.stringify(all));
  };
  const before = await skill();
  d.learns(run, 'Where to');
  d.learns(run, 'Destination');
  const after = await skill();
  assert.equal(after.digest, before.digest, 'what the owner has looked through has not changed');
  const files = [...(await skills.read(after, 'primary')).keys()].sort();
  assert.deepEqual(files, ['SKILL.md', 'task.json']);

  const note = () => d.store.readTx((r) => noteOf(r, d.home, 'primary', d.task().id, ['personal']));
  assert.equal(note().version, taughtAs);
  assert.deepEqual(
    note().earlier.map((x) => [x.what, x.by]),
    [
      [`The way through ${LARKWING} learned`, 'bot'],
      ['As you first said it', 'owner'],
    ],
  );
  // The last thing the owner changed is taken back, and not what code has learned since or before.
  const id = d.task().id;
  await d.phone.change('DELETE', `/tasks/primary/${id}/lines/asks:dates`);
  assert.deepEqual(
    d.task().inputs.map((i) => i.name),
    ['place'],
  );
  d.learns(run, 'City');
  await d.phone.change('POST', `/tasks/primary/${id}/undo`, {});
  assert.deepEqual(
    d.task().inputs.map((i) => i.name),
    ['place', 'dates'],
  );
  assert.equal(d.usable(run), 'City');
  // With the task its steps go too, and come back with it.
  await d.phone.change('DELETE', `/tasks/primary/${id}`);
  assert.equal(d.file(FILE), null);
  await d.phone.change('POST', `/tasks/primary/${id}/undo`, {});
  assert.equal(d.usable(run), 'City');
});

test('learned.bounds: a bot by itself changes no word, rule, place or account of a task', async (t) => {
  const d = await taught(t);
  const text = d.file(TASK_FILE) ?? assert.fail('no task');
  const run = d.run(0, []);
  const task = d.task();
  const account = `acc_${'1'.padStart(26, '0')}`;
  const LESS: [string, object][] = [
    ['a place', { sources: task.sources.slice(1), steps: task.steps.filter((s) => s.source === undefined) }],
    ['an account', { sources: task.sources.map((s) => ({ ...s, account })) }],
    ['another address', { sources: task.sources.map((s) => ({ ...s, origin: 'https://partner.example' })) }],
  ];
  const changes = (files: { path: string; text: string | null }[]): Promise<unknown> =>
    d.home.commit({
      ...{ verb: 'edit', files, origin: 'agent' },
      actor: { kind: 'bot', bot: 'primary', runId: run },
    });
  const isRefused = (e: unknown): boolean =>
    e instanceof XinuError && ['policy_blocked', 'invalid_argument'].includes(e.code);
  for (const [what, more] of LESS)
    await assert.rejects(
      changes([{ path: TASK_FILE, text: JSON.stringify({ ...task, ...more }) }]),
      isRefused,
      what,
    );
  await assert.rejects(changes([{ path: TASK_FILE, text: null }]), { code: 'policy_blocked' });
  const words = 'bots/primary/skills/trip-search/SKILL.md';
  const said = d.file(words) ?? assert.fail('no text');
  await assert.rejects(changes([{ path: words, text: `${said}\nBook it.\n` }]), { code: 'policy_blocked' });
  assert.equal(d.file(TASK_FILE), text);
  assert.equal(d.file(words), said);
});

test('learned.worse_goes_back: a run that is worse after a change of code undoes it, and one of the owner stays', async (t) => {
  const d = await taught(t);
  const PRICES = ['241 EUR', '268 EUR', '312 EUR'];
  const first = d.run(-60_000, PRICES);
  d.learns(first, 'Where to');
  assert.deepEqual(d.closes(first), [], 'there is nothing yet to hold it against');
  const second = d.run(60_000, PRICES.slice(0, 1));
  const [line = '', ...more] = d.closes(second);
  assert.match(line, /far fewer results.*I took that change back/);
  assert.deepEqual(more, []);
  assert.equal(d.file(FILE), null);

  await d.phone.change('DELETE', `/tasks/primary/${d.task().id}/lines/asks:dates`);
  const now = d.file(TASK_FILE);
  const third = d.run(120_000, []);
  assert.match(d.closes(third)[0] ?? '', /Since your last change .* gave nothing\. I left it as you said it/);
  assert.equal(d.file(TASK_FILE), now);
});

test('learned.void: steps that led nowhere are good for no later run until they are proved anew, however alike', async (t) => {
  const d = await taught(t);
  const [first, second, third] = [0, 1, 2].map((n) => d.run(n, ['241 EUR']));
  assert.ok(first && second && third);
  d.learns(first, 'Where to');
  d.misses(second);
  assert.deepEqual([d.usable(second), d.usable(third)], [null, null], 'the old proof still counts');
  d.learns(second, 'Where to');
  assert.deepEqual([d.usable(second), d.usable(third)], ['Where to', 'Where to']);
  // That a model found nothing there either proves nothing of the steps.
  d.misses(third);
  d.misses(third, false);
  assert.deepEqual([d.usable(third), d.usable(first)], [null, null], 'the old proof is good again');
  d.learns(first, 'Where to');
  assert.deepEqual([d.usable(third), d.usable(first)], ['Where to', 'Where to']);
  // No proof outlives the notes that could speak against it.
  assert.deepEqual([d.usable(first, 79), d.usable(first, 81)], ['Where to', null]);
});

test('learned.shared: a task of all bots keeps its ways in its one folder, proved there anew and for all of them', async (t) => {
  const d = await taught(t);
  const PRICES = ['241 EUR', '268 EUR', '312 EUR'];
  const first = d.run(-60_000, PRICES);
  d.learns(first, 'Where to');
  assert.equal(await d.ask(d.thread, 'All my bots can do this.'), 'succeeded', d.lines.slice(-8).join(''));
  const way = stepsFile(SHARED, ORIGIN);
  assert.notEqual(d.file(`${SHARED}/task.json`), null, d.said(d.thread).text);
  assert.deepEqual([d.file(FILE), d.file(way), d.usable(first)], [null, null, null], 'it came with the task');

  d.learns(first, 'Where to');
  assert.equal(d.file(FILE), null, 'a folder of its own would hide the task from this bot');
  const other = d.run(1, PRICES, 'ada');
  assert.deepEqual([d.usable(first), d.usable(other)], ['Where to', 'Where to']);
  const skills = new HomeSkills('shared', { home: () => d.home, store: () => d.store });
  const skill =
    (await skills.list('primary')).find((s) => s.name === 'trip-search') ?? assert.fail('no skill');
  assert.deepEqual([...(await skills.read(skill, 'primary')).keys()].sort(), ['SKILL.md', 'task.json']);

  // A run that is worse since then takes it back there too, and one that led nowhere ends it for every bot.
  assert.deepEqual(d.closes(first), []);
  assert.match(d.closes(d.run(60_000, PRICES.slice(0, 1)))[0] ?? '', /I took that change back/);
  assert.equal(d.file(way), null);
  d.learns(first, 'Destination');
  assert.equal(d.usable(first), 'Destination');
  d.misses(other);
  assert.deepEqual([d.usable(first), d.usable(other)], [null, null], 'it led nowhere for one of them');

  // With the last word of the owner taken back the task is this bot's own again, and nothing is left behind.
  await d.phone.change('POST', `/tasks/primary/${d.task().id}/undo`, {});
  assert.notEqual(d.file(TASK_FILE), null);
  const left = d.store.readTx((r) => d.home.view(r)?.list(SHARED));
  assert.deepEqual(left, []);
});

test('learned.bounds_shared: a bot by itself changes nothing of a task that all bots have either', async (t) => {
  const d = await taught(t);
  assert.equal(await d.ask(d.thread, 'All my bots can do this.'), 'succeeded', d.lines.slice(-8).join(''));
  const path = `${SHARED}/task.json`;
  assert.notEqual(d.file(path), null, d.said(d.thread).text);
  const by = { actor: { kind: 'bot', bot: 'primary', runId: d.run(0, []) }, origin: 'agent' } as const;
  d.store.readTx((r) => {
    const before = d.home.view(r) ?? assert.fail('there is no home');
    const without = (text: string | null): typeof before => ({
      ...before,
      read: (p) => (p === path ? text : before.read(p)),
    });
    const task = d.task();
    const less = JSON.stringify({ ...task, sources: task.sources.slice(1) });
    for (const text of [null, less])
      assert.throws(
        () => {
          requireInBounds(by, [path], () => ({ before, after: without(text) }));
        },
        { code: 'policy_blocked' },
      );
    requireInBounds({ ...by, origin: 'owner' }, [path], () => ({ before, after: without(null) }));
  });
});
