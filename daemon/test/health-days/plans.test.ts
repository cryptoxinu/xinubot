import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { lab, signIn } from '../support/codex-lab.ts';
import { type Step, planDaemon, resultOk, say } from '../support/plan-daemon.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';
import {
  ENVELOPE,
  HOME,
  SAID,
  atHome,
  botSaid,
  isIn,
  noCloudSawIt,
  walks,
  withSteps,
} from './support/lab.ts';

const ASKS = 'How many steps did I walk?';

/** What the program of a plan got back from the tool, in the middle of its turn. */
const claude = (got: unknown[]): Step => {
  return async (opts) => {
    const tool = opts.mcpServers['xinu']?.tools.find((x) => x.name === 'tool_call');
    if (tool === undefined) throw new Error('the child was given no tool_call');
    got.push(await tool.handler({ operation: 'call', args: { ...ENVELOPE } }));
    return [say('I have it.'), resultOk()];
  };
};

async function answered(d: WholeDaemon, isAtHome: boolean): Promise<void> {
  const thread = await d.thread();
  const runId = (await d.phone.send(thread, ASKS))['runId'] as string;
  assert.equal(await d.settled(runId), 'succeeded', d.lines.slice(-14).join(''));
  const all = botSaid(d, thread);
  assert.equal(all.length, 1, all.join('\n'));
  const said = all.join('\n');
  assert.match(said, isAtHome ? new RegExp(SAID) : /Steps: 48,213 yesterday/);
  const own = d.script.seen.filter((s) => s.provider === HOME.slug);
  assert.equal(own.length, isAtHome ? 1 : 0);
  if (isAtHome) assert.ok(isIn(own), 'the own model finds the call answered');
  noCloudSawIt(d);
}

for (const isAtHome of [true, false]) {
  const then = isAtHome ? 'the model of the owner’s own goes on' : 'code answers';

  test(`health.midway: a session of Claude gets no number back from the tool, and ${then}`, async (t) => {
    const got: unknown[] = [];
    const d = await planDaemon(t, [claude(got)], { native: walks(), signIns: [HOME] });
    if (isAtHome) await atHome(t, d);
    else d.store.tx((x) => x.prepare("DELETE FROM policy_items WHERE key = 'personal/home'").run());
    await withSteps(d);
    await answered(d, isAtHome);
    assert.equal(got.length, 1);
    assert.ok(!isIn(got), JSON.stringify(got));
    assert.ok(!isIn(d.probe.sessions.flatMap((s) => s.pushed)));
    assert.equal(d.probe.sessions.length, 1, 'no other session of the plan is opened');
  });

  test(`health.midway: a session of Codex gets no number back from the tool, and ${then}`, async (t) => {
    const got: JsonObject[] = [];
    const d = await lab(
      t,
      {
        plays: [
          async (x) => {
            got.push(await x.call('tool_call', { operation: 'call', args: { ...ENVELOPE } }));
            x.say('I have it.');
          },
        ],
      },
      { third: HOME, turns: walks() },
    );
    await signIn(d);
    if (isAtHome) await atHome(t, d);
    else d.store.tx((x) => x.prepare("DELETE FROM policy_items WHERE key = 'personal/home'").run());
    await withSteps(d);
    await answered(d, isAtHome);
    assert.equal(got.length, 1);
    assert.ok(!isIn(got), JSON.stringify(got));
    assert.ok(!isIn(d.codex.heard) && !isIn(d.codex.told));
  });
}
