import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Labels } from '@xinu/proto';
import { mail, send } from '../fakes/fixture-tools.ts';
import { PRIVATE, policyStart } from '../support/policy-start.ts';

const ANN = 'ann@example.com';

test('policy.owner_words: no standing order covers that the words of an answer of theirs go to somebody else', async (t) => {
  const p = await policyStart(t);
  p.known(p.mail, ANN);
  p.grant({
    ...{ tool: 'fixture_send', operation: 'send' },
    subject: { kind: 'contact', account: p.mail, handle: ANN },
  });
  const w = await p.atWork({ words: 'Good morning' });
  const answer = async (...privateSources: string[]): Promise<string> => {
    const labels: Labels = { ...PRIVATE, privateSources };
    const letter = send(mail(p.mail, { to: [ANN], subject: '' }), 'See you at the training');
    return (await p.judge(w.ctx, letter, { labels })).answer;
  };
  assert.equal(await answer('memory:personal'), 'allow', 'what a bot knows of the space');
  assert.equal(await answer('memory:personal', 'memory:personal:owner'), 'ask', 'what ways/earlier.ts says');
  await w.end();
});
