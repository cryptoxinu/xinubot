import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { systemClock } from '../../../daemon/src/clock.ts';
import { createLogger } from '../../../daemon/src/log.ts';
import { PatternRedactor } from '../../../daemon/src/redact/pattern-redactor.ts';
import { Installation, begin } from '../../../daemon/test/isolation/support/installation.ts';
import { quickStore } from '../../../daemon/test/support/quick-store.ts';
import { until } from '../../../daemon/test/support/scripted-client.ts';
import {
  type Seen,
  type Turn,
  ScriptedProvider,
  isJudge,
  judgedAs,
  nothingToKeep,
} from '../../../daemon/test/support/scripted-provider/script.ts';
import { wireServer } from '../../../daemon/test/support/scripted-provider/wire-server.ts';
import { putSignIn } from '../../../daemon/test/support/sign-in.ts';
import { BEHIND } from '../../../daemon/test/support/two-models.ts';
import { DECLINES, ORDER, REVIEW, refuses, says } from './talks.ts';

/** The option with which the daemon kills itself at this point. */
const killedAt = (point: string): string[] => [
  '--import',
  `data:text/javascript,${encodeURIComponent(`process.env.XINU_FAULT = '${point}';`)}`,
];
interface Scene {
  /** Where the daemon is killed. */
  point: string;
  /** What `main` answers, once for each time that it is asked. */
  main: Turn[];
  judge: Turn;
  second: Turn;
}
/** The real program is killed while it deals with a refusal, and started again. */
async function killed(t: TestContext, o: Scene) {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'told-')));
  mkdirSync(join(parent, 'shared'));
  const i = new Installation(t, parent, 'A');
  t.after(async () => {
    await i.kill();
    rmSync(parent, { recursive: true, force: true });
  });
  await i.prepare();
  const model = { provider: 'other', model: 'second', contextTokens: 200_000, maxOutputTokens: 16_000 };
  const seen = { judge: 0, second: 0 };
  const script = new ScriptedProvider(
    {
      models: [{ ...model, capabilities: ['cache'] }],
      turns: [],
      judge: true,
      answer(s) {
        const none = nothingToKeep(s);
        if (none !== undefined) return none;
        seen[isJudge(s) ? 'judge' : 'second'] += 1;
        return isJudge(s) ? o.judge : o.second;
      },
    },
    systemClock,
  );
  const server = await wireServer(t, {
    ...{ script, clock: systemClock, provider: { openai_compatible: 'other' } },
  });
  const redactor = new PatternRedactor();
  const log = createLogger({ write: () => undefined, clock: systemClock, redactor });
  const store = quickStore({ dir: i.dir, clock: systemClock, redactor, log });
  store.tx((tx) =>
    putSignIn(tx, {
      ...{ ...BEHIND, baseUrl: server.baseUrl('openai_compatible'), keyName: 'provider.second' },
      ...{ store: () => store, clock: systemClock },
    }),
  );
  store.close();

  await begin(i, { flags: killedAt(o.point) });
  await i.phone.change('POST', '/secrets/provider.second', { value: 'the-key-of-the-second' });
  // Where `second` cannot say what it is, `main` is asked, and says the same.
  Object.assign(i.model.script.script, {
    judge: true,
    answer(s: Seen): Turn | undefined {
      if (isJudge(s)) seen.judge += 1;
      return nothingToKeep(s) ?? (isJudge(s) ? o.judge : undefined);
    },
  });
  i.model.script.add(...o.main);
  const id = await i.thread();
  const runId = (await i.phone.send(id, ORDER))['runId'] as string;
  await i.ended;
  assert.equal(i.process?.signalCode, 'SIGKILL', i.lines.slice(-6).join('\n'));
  const before = { ...seen };

  await i.start();
  const run = () => i.rows('SELECT state, stand_ins FROM runs WHERE id = ?', runId)[0];
  await until(() => !['queued', 'running'].includes(String(run()?.['state'])), 'the end of the run');
  script.check();
  i.model.script.check();
  const cards = i.rows('SELECT kind, body FROM cards WHERE thread_id = ?', id).map((c) => {
    const body = JSON.parse(String(c['body'])) as { title?: string; text?: string };
    return body.title ?? body.text;
  });
  return {
    ...{ state: run()?.['state'], before, seen, cards },
    said: i
      .rows("SELECT blocks FROM messages WHERE thread_id = ? AND role <> 'owner'", id)
      .map((m) => String(m['blocks'])),
    declined: (JSON.parse(String(run()?.['stand_ins'])) as { declined?: string }[]).flatMap((x) =>
      x.declined === undefined ? [] : [x.declined],
    ),
  };
}

/** How often each is asked: a refusal that nobody had judged is asked for again, and one that was judged never is. */
for (const [when, point, asked] of [
  ['before the refusal is judged', 'after_answer_commit:1', { main: 2, judge: 1, second: 1 }],
  ['after it is judged', 'before_ask_commit:2', { main: 1, judge: 1, second: 1 }],
  ['before the next answer is kept', 'before_answer_commit:2', { main: 1, judge: 1, second: 2 }],
] as const)
  test(`told.killed ${when}: the next model does the work, and the owner never reads the refusal`, async (t) => {
    const x = await killed(t, {
      ...{ point, judge: judgedAs('declined'), second: says(REVIEW) },
      main: Array.from({ length: asked.main }, () => says(DECLINES)),
    });
    assert.equal(x.state, 'succeeded');
    assert.equal(x.said.length, 1, JSON.stringify(x.said));
    assert.ok(x.said[0]?.includes(REVIEW));
    assert.deepEqual(x.seen, { judge: asked.judge, second: asked.second });
    assert.deepEqual(x.declined, ['words']);
  });

test('told.killed when nobody could judge it: no other model is asked after the start either, and the line stands once', async (t) => {
  const x = await killed(t, {
    ...{ point: 'before_terminal_commit:1', judge: refuses, second: says('What nobody should write.') },
    main: [refuses],
  });
  assert.deepEqual([x.state, x.said, x.seen.second], ['failed', [], 0]);
  assert.deepEqual(x.seen, x.before, 'what was found out is kept');
  assert.equal(x.cards.length, 1, JSON.stringify(x.cards));
  assert.match(String(x.cards[0]), /turned this down/);
});

test('told.killed when both have turned it down: nobody is asked again, and the line stands once', async (t) => {
  const x = await killed(t, {
    ...{ point: 'before_terminal_commit:1', judge: judgedAs('declined'), second: says(DECLINES) },
    main: [says(DECLINES)],
  });
  assert.deepEqual([x.state, x.said], ['failed', []]);
  assert.deepEqual(x.seen, { judge: 2, second: 1 });
  assert.equal(x.cards.length, 1, JSON.stringify(x.cards));
  assert.match(String(x.cards[0]), /main and second turned this down/);
});
