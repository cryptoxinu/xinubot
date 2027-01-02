import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TextBlock } from '@xinu/proto';
import { registerFacts } from '../../src/policy/registries.ts';
import { type Call, mail, read, send } from '../fakes/fixture-tools.ts';
import { policyStart } from '../support/policy-start.ts';
import { ruleIds } from '../support/policy-table.ts';

const SAM = 'sam@old.example';

test('policy.heard: words out of the open room ask once for what goes out, and for nothing else', async (t) => {
  const p = await policyStart(t);
  p.known(p.mail, SAM);
  const letter = send(mail(p.mail, { to: [SAM] }), 'Hello', { draftHolds: true });
  const rules = async (how?: TextBlock['heard']): Promise<[string, string[]]> => {
    const w = await p.atWork({ mode: 'run_everything', ...(how === undefined ? {} : { heard: how }) });
    assert.equal((await p.judge(w.ctx, read())).answer, 'allow', `${how}: reading needs nobody`);
    const d = await p.judge(w.ctx, letter);
    await w.end();
    return [d.answer, ruleIds(d).filter((r) => r === 'heard_open')];
  };
  assert.deepEqual(await rules(), ['allow', []], 'typed');
  assert.deepEqual(await rules('button'), ['allow', []], 'the owner held the button');
  assert.deepEqual(await rules('worn'), ['allow', []], 'the microphone was on the owner');
  assert.deepEqual(await rules('open'), ['ask', ['heard_open']]);
  assert.deepEqual(await rules('name'), ['ask', ['heard_open']]);
});

test('policy.heard: work that such words handed on asks too, and one yes lets the act go', async (t) => {
  const p = await policyStart(t);
  p.known(p.mail, SAM);
  const letter = send(mail(p.mail, { to: [SAM] }), 'Hello', { draftHolds: true });
  const above = await p.atWork({ mode: 'run_everything', heard: 'open' });
  const below = p.run(p.child(above.run.id));
  assert.deepEqual(ruleIds(await p.judge({ run: below }, letter)), ['heard_open']);

  const { action } = await p.propose(above.ctx, letter);
  assert.equal(p.cards('approval').length, 1);
  p.decide(action?.id ?? '', 'once');
  await p.send(above.ctx, action?.id ?? '');
  assert.equal(p.service.done.length, 1);
  assert.equal(p.cards('approval').length, 1, 'it asks once');
});

test('policy.heard: such words let no Mac listen to a meeting unasked, and end one at once', async (t) => {
  const p = await policyStart(t, {
    wire: () => {
      registerFacts('meeting', '*', []);
    },
  });
  const meeting = (operation: string): Call => ({
    ...{ tool: 'meeting', operation, effect: 'internal_write', target: {}, account: null },
    ...{ payload: new TextEncoder().encode('{}'), subject: null, risks: [] },
  });
  for (const [how, answer, rules] of [
    [undefined, 'allow', []],
    ['button', 'allow', []],
    ['worn', 'allow', []],
    ['open', 'ask', ['heard_open']],
    ['name', 'ask', ['heard_open']],
  ] as const) {
    const w = await p.atWork({ mode: 'run_everything', ...(how === undefined ? {} : { heard: how }) });
    const begins = await p.judge(w.ctx, meeting('start'));
    const ends = await p.judge(w.ctx, meeting('stop'));
    await w.end();
    assert.equal(begins.answer, answer, `${how}`);
    assert.deepEqual(
      ruleIds(begins).filter((r) => r === 'heard_open'),
      rules,
      `${how}`,
    );
    assert.equal(ends.answer, 'allow', `${how}: the end takes nothing from anybody`);
  }
});
