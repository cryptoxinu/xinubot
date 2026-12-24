import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { systemClock } from '../../src/clock.ts';
import { createLogger } from '../../src/log.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import { Installation, begin } from '../isolation/support/installation.ts';
import { quickStore } from '../support/quick-store.ts';
import { until } from '../support/scripted-client.ts';
import { ScriptedProvider } from '../support/scripted-provider/script.ts';
import { wireServer } from '../support/scripted-provider/wire-server.ts';
import { putSignIn } from '../support/sign-in.ts';
import { BEHIND, fails, says } from '../support/two-models.ts';

/** The option with which the daemon kills itself at this point. */
const killedAt = (point: string): string[] => [
  '--import',
  `data:text/javascript,${encodeURIComponent(`process.env.XINU_FAULT = '${point}:1';`)}`,
];

/** What the second model is asked again after the kill: an answer that was not kept is asked for once more. */
for (const [point, answers] of [
  ['before_answer_commit', 2],
  ['after_answer_commit', 1],
  ['before_terminal_commit', 1],
] as const)
  test(`stand_in.killed ${point}: the answer of the second model and its one line are there once`, async (t) => {
    const parent = realpathSync(mkdtempSync(join(tmpdir(), 'xinu-stand-in-')));
    mkdirSync(join(parent, 'shared'));
    const i = new Installation(t, parent, 'A');
    t.after(async () => {
      await i.kill();
      rmSync(parent, { recursive: true, force: true });
    });
    await i.prepare();
    const model = { provider: 'other', model: 'second', contextTokens: 200_000, maxOutputTokens: 16_000 };
    const turns = Array.from({ length: answers }, () => says('other', 'All the same.'));
    const script = new ScriptedProvider(
      { models: [{ ...model, capabilities: ['cache'] }], turns },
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
    i.model.script.add(fails());
    const id = await i.thread();
    const runId = (await i.phone.send(id, 'Hello'))['runId'] as string;
    await i.ended;
    assert.equal(i.process?.signalCode, 'SIGKILL', i.lines.slice(-6).join('\n'));

    await i.start();
    const state = (): unknown => i.rows('SELECT state FROM runs WHERE id = ?', runId)[0]?.['state'];
    await until(() => state() === 'succeeded', 'the end of the run');
    const said = i.rows("SELECT blocks FROM messages WHERE thread_id = ? AND role = 'bot'", id);
    assert.equal(said.length, 1);
    assert.match(String(said[0]?.['blocks']), /All the same\./);
    const lines = i.rows("SELECT body FROM cards WHERE thread_id = ? AND kind = 'notice'", id);
    assert.equal(lines.length, 1, JSON.stringify(lines));
    assert.match(String(lines[0]?.['body']), /second answers here, because main cannot take more now/);
    script.check();
    i.model.script.check();
  });
