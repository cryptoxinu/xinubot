import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Labels } from '@xinu/proto';
import { mail, send } from '../fakes/fixture-tools.ts';
import { PRIVATE, policyStart } from '../support/policy-start.ts';

const ANN = 'ann@example.com';

test('policy.owner_words: no standing order covers that the words of an answer of theirs go to somebody else', async (t) => {
  const p = await policyStart(t);
  p.known(p.mail, ANN);
  const grant = (coversDisclosure: boolean): string =>
    p.grant({
      coversDisclosure,
      ...{ tool: 'fixture_send', operation: 'send' },
      subject: { kind: 'contact', account: p.mail, handle: ANN },
    });
  const first = grant(false);
  const w = await p.atWork({ words: 'Good morning' });
  const answer = async (...privateSources: string[]): Promise<string> => {
    const labels: Labels = { ...PRIVATE, privateSources };
    const letter = send(mail(p.mail, { to: [ANN], subject: '' }), 'See you at the training');
    return (await p.judge(w.ctx, letter, { labels })).answer;
  };
  assert.equal(await answer('memory:work'), 'allow', 'what a bot knows of the space');
  assert.equal(await answer('memory:work', 'memory:work:owner'), 'ask', 'what ways/earlier.ts says');
  p.tx((tx) => p.port('grants').revoke(tx, first, 'test'));
  grant(true);
  assert.equal(await answer('memory:personal'), 'allow', 'the grant includes private material');
  assert.equal(await answer('memory:work', 'memory:work:owner'), 'ask', 'even with disclosure selected');
  await w.end();
});
