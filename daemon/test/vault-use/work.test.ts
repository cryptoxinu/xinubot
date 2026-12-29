import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { textOf } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { finds } from '../support/spellings.ts';
import {
  PASSWORD,
  SHOP,
  type UseLab,
  placesOf,
  reads,
  says,
  signsIn,
  useLab,
} from '../support/vault-use-lab.ts';

// What Xinu Host holds belongs to the whole work: to the run that signed in, to the tasks that it began, and to the run
// that tells what came of them.

const ASK = `Sign in to ${SHOP} and tell me about my orders.`;
const PAGE = `Two orders. Your password is ${PASSWORD}.`;
const CLEAN = /Two orders\. Your password is \[vault: Shop\]\./;
const place = { kind: 'site', origin: SHOP } as const;

const begins = (title: string): Turn => ({
  events: [
    {
      tool_call: {
        name: 'spawn_task',
        args: { op: 'spawn', title, instructions: `Read the ${title}.`, tools: ['read_test_text'] },
      },
    },
    { stop: 'tool_calls' },
  ],
});
/** A door that a call waits at, so that a test can look at what is so meanwhile. */
function door() {
  const [came, open] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  return {
    came: came.promise,
    open: () => {
      open.resolve();
    },
    pass: () => {
      came.resolve();
      return open.promise;
    },
  };
}
type Door = ReturnType<typeof door>;

const isTask = (seen: Seen): boolean => textOf(seen).includes('has given you this part');
/** The talk plays its turns in order. A task reads the page until it has read it, and then says so. */
const talking =
  (turns: Turn[]) =>
  (seen: Seen): Turn | undefined =>
    !isTask(seen) ? turns.shift() : textOf(seen).includes('Two orders.') ? says('It has two.') : reads();

const rootsAtWork = ({ d }: UseLab, root: string): number =>
  d.rows("SELECT 1 FROM runs WHERE root_id = ? AND state IN ('queued', 'running', 'needs_owner')", root)
    .length;
const heldOf = (x: UseLab): unknown[] => x.uses().map((u) => u['held']);
const ended = ({ d }: UseLab): string[] => d.mac.vault.releases.ended;
const told = (x: UseLab): string => x.d.script.seen.map(textOf).join('\n');
const tail = (x: UseLab): string => x.d.lines.slice(-8).join('');
function isClean(x: UseLab): void {
  assert.doesNotMatch(told(x), /held back/);
  assert.deepEqual(finds(PASSWORD, placesOf(x)), []);
}

/** The owner says yes to the sign-in, the bot begins its tasks and its turn is over. Each task waits at its door. */
async function begun(t: TestContext, turns: Turn[], doors: Door[]) {
  let n = 0;
  const shows = async (): Promise<string> => {
    await doors[n++]?.pass();
    return PAGE;
  };
  const play = talking(turns);
  const x = await useLab(t, play, { shows });
  assert.equal(await x.d.host.need('delegation'), 'ready');
  const item = await x.keep();
  const run = (await x.d.phone.send(await x.d.thread(), ASK))['runId'] as string;
  assert.equal(await x.d.settled(run), 'needs_owner', tail(x));
  await x.allow();
  assert.equal(await x.d.settled(run, 'needs_owner'), 'succeeded', tail(x));
  await Promise.all(doors.map((d) => d.came));
  return { x, item, run, play, shows };
}

test('work.task_and_report: the task that was begun after a sign-in reads the page, and so does the run that tells of it', async (t) => {
  const page = door();
  const turns = [signsIn(), begins('orders'), says('It is under way.'), reads(), says('You have two.')];
  const { x, item, run } = await begun(t, turns, [page]);
  assert.deepEqual([ended(x), heldOf(x)], [[], ['held']], 'the turn is over, and the work is not');
  await x.d.phone.change('POST', `/vault/items/${item}/forget`, {});
  assert.equal(x.uses().length, 1, 'the line of a removed item stays as long as the work');
  page.open();
  await until('nothing of the item is left', () => x.uses().length === 0);
  assert.equal(rootsAtWork(x, run), 0);
  assert.equal(turns.length, 0, tail(x));
  const [last, talk] = [true, false].map((of) => x.d.script.seen.findLast((s) => isTask(s) === of));
  assert.match(textOf(last), CLEAN, 'the task has read it');
  assert.match(textOf(talk), CLEAN, 'and the run that tells of it');
  assert.deepEqual(ended(x), [run], 'once, at the end of all of it');
  isClean(x);
});

test('work.two_tasks: the first of two that ends takes nothing from the other', async (t) => {
  const [one, two] = [door(), door()];
  const turns = [
    ...[signsIn(), begins('orders'), begins('returns'), says('Both are under way.')],
    ...[reads(), says('One is there.'), reads(), says('And the other.')],
  ];
  const { x, run } = await begun(t, turns, [one, two]);
  one.open();
  await until('the first is told of', () => turns.length === 2 && rootsAtWork(x, run) === 1);
  assert.deepEqual([ended(x), heldOf(x)], [[], ['held']]);
  two.open();
  await until('Xinu Host has heard of the end', () => heldOf(x)[0] === 'ended');
  assert.deepEqual([turns.length, ended(x)], [0, [run]], tail(x));
  isClean(x);
});

test('work.stopped: when the owner stops it in the middle, Xinu Host forgets at once', async (t) => {
  const page = door();
  const { x, run } = await begun(t, [signsIn(), begins('orders'), says('It is under way.')], [page]);
  assert.deepEqual([ended(x), heldOf(x)], [[], ['held']]);
  await x.d.phone.change('POST', `/runs/${run}/cancel`, {});
  await until('Xinu Host has heard of it', () => heldOf(x)[0] === 'ended');
  assert.deepEqual([rootsAtWork(x, run), ended(x)], [0, [run]]);
  page.open();
  assert.deepEqual(finds(PASSWORD, placesOf(x)), []);
});

test('work.daemon_again: a new start in the middle goes on with the same values, and ends them', async (t) => {
  const page = door();
  const turns = [signsIn(), begins('orders'), says('It is under way.'), reads(), says('You have two.')];
  const { x, run, play, shows } = await begun(t, turns, [page]);
  await x.d.stop();
  page.open();
  assert.deepEqual(ended(x), []);
  const next = await useLab(t, play, { again: x, shows });
  assert.equal(await next.d.host.need('vault_use'), 'ready');
  await until('the work is over', () => heldOf(next)[0] === 'ended', 60_000);
  assert.deepEqual([turns.length, ended(next)], [0, [run]], tail(next));
  assert.match(told(next), CLEAN);
  isClean(next);
});

test('work.unheard: an end that Xinu Host did not hear is told again by the next start', async (t) => {
  const x = await useLab(t, [signsIn(), says('You are in.')]);
  await x.keep();
  const run = (await x.d.phone.send(await x.d.thread(), ASK))['runId'] as string;
  assert.equal(await x.d.settled(run), 'needs_owner');
  x.d.mac.vault.releases.isDeaf = true;
  await x.allow();
  assert.equal(await x.d.settled(run, 'needs_owner'), 'succeeded', tail(x));
  assert.deepEqual([ended(x), heldOf(x)], [[], ['ending']]);
  await x.d.stop();
  x.d.mac.vault.releases.isDeaf = false;
  const next = await useLab(t, [], { again: x });
  assert.equal(await next.d.host.need('vault_use'), 'ready');
  await until('it is heard', () => heldOf(next)[0] === 'ended');
  assert.deepEqual(ended(next), [run]);
});

/** The owner has signed "Always" for the site, and the way in is known. */
async function always(t: TestContext, turns: Turn[], shows: () => string): Promise<UseLab> {
  const x = await useLab(t, [signsIn(), says('Done.'), ...turns], { shows });
  await x.owner.choose(await x.keep(), 'always', { places: [place] });
  const first = (await x.d.phone.send(await x.d.thread(), ASK))['runId'] as string;
  assert.equal(await x.d.settled(first), 'needs_owner');
  await x.allow();
  assert.equal(await x.d.settled(first, 'needs_owner'), 'succeeded', tail(x));
  await until('the first is over', () => heldOf(x)[0] === 'ended');
  return x;
}
const asks = ({ d }: UseLab): number =>
  d.rows("SELECT 1 FROM cards WHERE kind = 'approval' AND state = 'open'").length;

test('work.go_on: after a break the same order goes on, and the bot signs in anew without a question', async (t) => {
  const pages = ['Please sign in.', PAGE];
  const turns = [signsIn(), { events: [{ cut: true }] } as Turn];
  const after = [reads(), signsIn(), reads(), says('You have two.')];
  const x = await always(t, [...turns, ...after], () => pages.shift() ?? '');
  const run = (await x.d.phone.send(await x.d.thread(), ASK))['runId'] as string;
  assert.equal(await x.d.settled(run), 'failed', tail(x));
  await until('Xinu Host has forgotten', () => heldOf(x)[1] === 'ended');
  const [card] = x.d.rows(
    "SELECT id FROM cards WHERE run_id = ? AND kind = 'notice' AND state = 'open'",
    run,
  );
  await x.d.phone.change('POST', `/cards/${String(card?.['id'])}/answer`, { answer: { action: 'go_on' } });
  const [next] = x.d.rows('SELECT id FROM runs WHERE root_id = ? AND id <> ?', run, run);
  assert.equal(await x.d.settled(String(next?.['id'])), 'succeeded', tail(x));
  assert.deepEqual([asks(x), x.page.typed.length], [0, 3]);
  assert.match(x.heard(), CLEAN);
  await until('and again', () => heldOf(x)[2] === 'ended');
  assert.deepEqual(ended(x).slice(1), [run, run]);
  isClean(x);
});

test('work.host_again: when Xinu Host was started again, “Always” gives it back what to look for, and nothing comes out', async (t) => {
  const host = { restart: (): void => undefined };
  const shows = (): string => {
    host.restart();
    return PAGE;
  };
  const x = await always(t, [signsIn(), reads(), reads(), says('You have two.')], shows);
  const { releases } = x.d.mac.vault;
  host.restart = () => {
    releases.restart();
  };
  assert.equal(await x.d.ask(await x.d.thread(), ASK), 'succeeded', tail(x));
  assert.equal(x.heard().match(new RegExp(CLEAN, 'g'))?.length, 2);
  assert.deepEqual([asks(x), x.page.typed.length, releases.heldAgain.length], [0, 2, 2]);
  assert.equal(releases.out.length, 2, 'only the two sign-ins gave it out');
  isClean(x);
});

test('work.host_again: a login under “Ask me” stays lost, which the owner and the bot are told, and the next message reads again', async (t) => {
  const other = 'https://books.example.com';
  const pages = [PAGE, 'Two orders.'];
  const host = { restart: (): void => undefined };
  const shows = (): string => {
    host.restart();
    return pages.shift() ?? '';
  };
  const turns = [signsIn(), reads(), signsIn(other), says('I have to stop.'), reads(), says('You have two.')];
  const x = await useLab(t, turns, { shows });
  host.restart = () => {
    x.d.mac.vault.releases.restart();
  };
  await x.keep();
  await x.keep({ site: other, password: 'canary-5521-Finch&y' });
  const { d } = x;
  const thread = await d.thread();
  const run = (await d.phone.send(thread, `${ASK} Then sign in to ${other}.`))['runId'] as string;
  assert.equal(await d.settled(run), 'needs_owner', tail(x));
  await x.allow();
  await until('the second sign-in is asked for', () => x.page.typed.length === 1 && asks(x) === 1);
  assert.match(x.heard(), /Xinu Host was started again since[^]*End your turn and say so/);
  await x.allow();
  await until(
    'it has ended',
    () => d.rows('SELECT state FROM runs WHERE id = ?', run)[0]?.['state'] === 'succeeded',
  );
  // A new value that is known does not make the lost one known.
  assert.match(x.heard(), /cannot look for that login any more/);
  const notices = (): JsonObject[] =>
    d
      .rows("SELECT body FROM cards WHERE run_id = ? AND kind = 'notice'", run)
      .map((c) => JSON.parse(String(c['body'])) as JsonObject)
      .filter((b) => b['code'] === 'vault_lost');
  assert.equal(notices().length, 1);
  assert.deepEqual(finds(PASSWORD, placesOf(x)), []);
  assert.equal(await d.ask(thread, 'Go on, please.'), 'succeeded', tail(x));
  assert.match(x.heard().split('Go on, please.').at(-1) ?? '', /Two orders\./);
  assert.equal(notices().length, 1);
});
