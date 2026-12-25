import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { systemClock } from '../../../daemon/src/clock.ts';
import { createLogger } from '../../../daemon/src/log.ts';
import { PatternRedactor } from '../../../daemon/src/redact/pattern-redactor.ts';
import { Installation, begin } from '../../../daemon/test/isolation/support/installation.ts';
import { quickStore } from '../../../daemon/test/support/quick-store.ts';
import { until } from '../../../daemon/test/support/scripted-client.ts';
import {
  type Turn,
  ScriptedProvider,
  nothingToKeep,
} from '../../../daemon/test/support/scripted-provider/script.ts';
import { wireServer } from '../../../daemon/test/support/scripted-provider/wire-server.ts';
import { putSignIn } from '../../../daemon/test/support/sign-in.ts';
import { BEHIND } from '../../../daemon/test/support/two-models.ts';

/** The option with which the daemon kills itself at this point. */
const killedAt = (point: string): string[] => [
  '--import',
  `data:text/javascript,${encodeURIComponent(`process.env.XINU_FAULT = '${point}';`)}`,
];
const REVIEW = 'One star. The fish was cold.';
const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
const refuses: Turn = { events: [{ text: "I'd rather not write that." }, { stop: 'end' }] };

/** How often each is asked: a refusal that nobody had judged is asked for again, and one that was judged never is. */
for (const [when, point, asked] of [
  ['before the refusal is judged', 'after_answer_commit:1', { main: 2, judge: 1, second: 1 }],
  ['after it is judged', 'before_ask_commit:2', { main: 1, judge: 1, second: 1 }],
  ['before the next answer is kept', 'before_answer_commit:2', { main: 1, judge: 1, second: 2 }],
] as const)
  test(`told.killed ${when}: the next model does the work, and the owner never reads the refusal`, async (t) => {
    const parent = realpathSync(mkdtempSync(join(tmpdir(), 'xinu-told-')));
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
        answer(s) {
          const none = nothingToKeep(s);
          if (none !== undefined) return none;
          const isJudge = s.blocks.some((b) => b.text?.includes('</answer>') === true);
          seen[isJudge ? 'judge' : 'second'] += 1;
          return says(isJudge ? '{"order":"fine","answer":"declined"}' : REVIEW);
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

    await begin(i, { flags: killedAt(point) });
    await i.phone.change('POST', '/secrets/provider.second', { value: 'the-key-of-the-second' });
    for (let n = 0; n < asked.main; n++) i.model.script.add(refuses);
    const id = await i.thread();
    const runId = (await i.phone.send(id, 'Write a one-star review of the fish.'))['runId'] as string;
    await i.ended;
    assert.equal(i.process?.signalCode, 'SIGKILL', i.lines.slice(-6).join('\n'));

    await i.start();
    const state = (): unknown => i.rows('SELECT state FROM runs WHERE id = ?', runId)[0]?.['state'];
    await until(() => state() === 'succeeded', 'the end of the run');
    const said = i.rows("SELECT blocks FROM messages WHERE thread_id = ? AND role <> 'owner'", id);
    assert.equal(said.length, 1, JSON.stringify(said));
    assert.ok(String(said[0]?.['blocks']).includes(REVIEW));
    assert.deepEqual(seen, { judge: asked.judge, second: asked.second });
    const kept = JSON.parse(
      String(i.rows('SELECT stand_ins FROM runs WHERE id = ?', runId)[0]?.['stand_ins']),
    ) as { declined?: string }[];
    assert.equal(kept.filter((x) => x.declined === 'words').length, 1);
    script.check();
    i.model.script.check();
  });
