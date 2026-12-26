import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { schedulerModule } from '../../../daemon/src/scheduler/module.ts';
import { SandboxedScripts } from '../../../daemon/src/scheduler/scripts.ts';
import { dataDir } from '../../../daemon/src/store/datadir.ts';
import { type FixtureWeb, page, startFixtureWeb } from '../../../daemon/test/support/fixture-web.ts';
import { until } from '../../../daemon/test/support/model-lab.ts';
import { plainRunner } from '../../../daemon/test/support/plain-runner.ts';
import type { Turn } from '../../../daemon/test/support/scripted-provider/script.ts';
import { type WholeDaemon, wholeDaemon } from '../../../daemon/test/support/whole-daemon.ts';
import type { JsonObject } from '../../../proto/gen/ts/index.ts';
import { calls, says } from '../../src/world/story.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** Longer than what was missed waits after a sleep of the Mac, which is what a jump of the clock looks like. */
const AWAKE = 3 * MINUTE;
const PATH = '/conference';
const URL = `https://docs.example.com${PATH}`;
const ENDED = "state NOT IN ('due', 'running')";

const schedule = (operation: string, args: JsonObject): Turn =>
  calls('tool_call', { op: 'call', name: 'schedule', operation, args });
/** Remembers the words of the page, and wakes the model only when they are others than the last time. */
const GATE = {
  ...{ language: 'js', reads: [URL] },
  source: `import { execFileSync } from 'node:child_process';
let text = '';
for await (const c of process.stdin) text += c;
const { state } = JSON.parse(text);
const now = execFileSync('get', ['${URL}'], { encoding: 'utf8' });
const wake = typeof state === 'string' && state !== now;
console.log(JSON.stringify({ wake, ...(wake ? { context: now } : {}), state: now }));`,
};
const WATCH: JsonObject = {
  ...{ name: 'Registration for the conference', slug: 'conference', gate: GATE },
  prompt: 'Say whether registration has opened. Send a card only when it has, with the link.',
  trigger: { kind: 'cron', expr: '0 * * * *', tz: 'owner' },
  ...{ stopAfterResults: 1, expiresAt: Date.now() + 90 * 24 * HOUR },
};
const conference = (words: string, footer = 'Made in March.') => ({
  body: page('The conference', words, 'It takes three days, in the old harbour of the town.', footer),
});
const CLOSED = conference('Registration is not open yet.');

interface Lab {
  x: WholeDaemon;
  web: FixtureWeb;
  /** So many hours pass, one after the other. The Mac sleeps in each until just after it is due, and then it is done. */
  hours: (n: number) => Promise<void>;
  /** How each firing ended, the oldest first. */
  states: () => string[];
  notices: () => string[];
}

/** The owner asks for the watch, the bot tries the script and proposes it, and the owner says yes. */
async function watching(t: TestContext, turns: Turn[]): Promise<Lab> {
  const web = await startFixtureWeb(t);
  web.set(PATH, CLOSED);
  const making = [
    calls('web_fetch', { op: 'fetch', urls: [URL] }),
    schedule('test_gate', { script: GATE }),
    schedule('create', { automation: WATCH }),
    says('I look each hour and tell you once it opens.'),
  ];
  const x = await wholeDaemon(t, [...making, ...turns], {
    web,
    ...(process.platform === 'darwin'
      ? {}
      : {
          swap: (m, root) =>
            m.name === 'scheduler'
              ? schedulerModule({
                  dir: dataDir(root),
                  scripts: new SandboxedScripts({
                    ...{
                      sandbox: () => Promise.resolve(plainRunner),
                      folder: `${root}/workspaces/.automations`,
                    },
                    developer: null,
                  }),
                })
              : m,
        }),
  });
  assert.equal(await x.host.need('scheduler'), 'ready', x.lines.slice(-8).join(''));
  // Five minutes past the hour, so that the time which the test itself takes brings no firing more.
  const past = x.host.clock.now() % HOUR;
  x.later((HOUR - past + 5 * MINUTE) % HOUR);
  const thread = await x.thread();
  const asked = `Tell me when registration opens on ${URL}`;
  assert.equal(await x.ask(thread, asked), 'needs_owner', x.lines.slice(-8).join(''));
  assert.match(x.script.seen[2]?.blocks.at(-1)?.body ?? '', /wake/, 'the bot has seen what its script says');
  assert.equal(await x.settled(await x.approve(), 'needs_owner'), 'succeeded', x.lines.slice(-8).join(''));

  const states = (): string[] =>
    x
      .rows("SELECT state FROM occurrences WHERE automation = 'conference' ORDER BY due_at, id")
      .map((o) => String(o['state']));
  return {
    ...{ x, web, states },
    async hours(n) {
      for (let i = 0; i < n; i++) {
        const before = states().length;
        await x.waited(HOUR - AWAKE);
        await until('it is due', () => states().length > before);
        await x.waited(AWAKE);
        await until(
          'the hour is over',
          () =>
            x.rows(`SELECT id FROM occurrences WHERE automation = 'conference' AND NOT (${ENDED})`).length ===
            0,
        );
      }
    },
    notices: () =>
      x
        .rows("SELECT body FROM cards WHERE kind = 'notice'")
        .map((c) => (JSON.parse(String(c['body'])) as { code: string }).code)
        .filter((code) => code.startsWith('automation_')),
  };
}
const count = (all: readonly string[], one: string): number => all.filter((s) => s === one).length;

test('S7.silent: a day without a change, another change and the real one are 26 looks, two calls of a model and one card', async (t) => {
  const { x, web, hours, states, notices } = await watching(t, [
    says('Only the foot of the page is another.'),
    calls('send_card', { op: 'text', markdown: `Registration is open: ${URL}` }),
    says('Done.'),
  ]);
  const [asked, read] = [x.script.seen.length, web.hits(PATH)];
  await hours(24);
  assert.deepEqual([states().length, count(states(), 'gated_out')], [24, 24]);
  assert.equal(web.hits(PATH) - read, 24, 'the page was read each hour');
  assert.equal(x.script.seen.length, asked, 'and no model was asked');

  web.set(PATH, conference('Registration is not open yet.', 'Made in April.'));
  await hours(1);
  assert.equal(states().at(-1), 'nothing_to_do');
  web.set(PATH, conference('Registration is open.'));
  await hours(1);
  assert.deepEqual([states().length, states().at(-1)], [26, 'done']);

  const runs = x.rows("SELECT state, attended FROM runs WHERE source = 'automation' ORDER BY id");
  assert.deepEqual(
    runs.map((r) => [r['state'], r['attended']]),
    [
      ['nothing_to_do', 0],
      ['succeeded', 0],
    ],
  );
  const cards = x.rows(
    "SELECT body FROM cards WHERE kind = 'text' AND run_id IN (SELECT id FROM runs WHERE source = 'automation')",
  );
  assert.equal(cards.length, 1);
  assert.ok(String(cards[0]?.['body']).includes(URL));
  assert.deepEqual(notices(), []);
  assert.equal(x.rows('SELECT enabled FROM automations')[0]?.['enabled'], 0, 'it was for one result');
  x.script.check();
  await x.waited(3 * HOUR);
  assert.equal(states().length, 26);
});

test('S7.unreadable: a page that cannot be read three times is one notice, and it goes on when the page is back', async (t) => {
  const { x, web, hours, states, notices } = await watching(t, []);
  await hours(1);
  const asked = x.script.seen.length;
  web.set(PATH, { status: 500, body: 'broken' });
  await hours(3);
  assert.deepEqual([count(states(), 'failed'), notices().length], [3, 1], x.lines.slice(-8).join(''));
  web.set(PATH, CLOSED);
  await hours(1);
  assert.deepEqual([states().at(-1), notices().length], ['gated_out', 1]);
  assert.equal(x.script.seen.length, asked);
});

test('S7.down: five hours without the daemon are one look', async (t) => {
  const { x, hours, states, web } = await watching(t, []);
  await hours(1);
  const read = web.hits(PATH);
  await x.waited(5 * HOUR);
  await until('it is due', () => states().length === 6);
  await x.waited(AWAKE);
  await until('it has looked', () => count(states(), 'gated_out') === 2);
  assert.deepEqual([states().length, count(states(), 'coalesced')], [6, 4]);
  assert.equal(web.hits(PATH) - read, 1);
});
