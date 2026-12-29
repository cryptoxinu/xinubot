import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mail, read, send } from '../fakes/fixture-tools.ts';
import { type PolicyTest, policyStart } from '../support/policy-start.ts';
import { ruleIds } from '../support/policy-table.ts';

const SAM = 'sam@old.example';
/** Says how the words behind this run were heard, as the app that took them does. */
const heard = (p: PolicyTest, run: string, how: string): void =>
  p.tx(
    (t) =>
      void t
        .prepare("UPDATE messages SET blocks = json_set(blocks, '$[0].heard', ?) WHERE run_id = ?")
        .run([how, run]),
  );

test('policy.heard: words out of the open room ask once for what goes out, and for nothing else', async (t) => {
  const p = await policyStart(t);
  p.known(p.mail, SAM);
  const letter = send(mail(p.mail, { to: [SAM] }), 'Hello', { draftHolds: true });
  const rules = async (how?: string): Promise<[string, string[]]> => {
    const w = await p.atWork({ mode: 'run_everything' });
    if (how !== undefined) heard(p, w.run.id, how);
    assert.equal((await p.judge(w.ctx, read())).answer, 'allow', `${how}: reading needs nobody`);
    const d = await p.judge(w.ctx, letter);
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
  const above = await p.atWork({ mode: 'run_everything' });
  heard(p, above.run.id, 'open');
  const below = p.run(p.child(above.run.id));
  assert.deepEqual(ruleIds(await p.judge({ run: below }, letter)), ['heard_open']);

  const { action } = await p.propose(above.ctx, letter);
  assert.equal(p.cards('approval').length, 1);
  p.decide(action?.id ?? '', 'once');
  await p.send(above.ctx, action?.id ?? '');
  assert.equal(p.service.done.length, 1);
  assert.equal(p.cards('approval').length, 1, 'it asks once');
});
