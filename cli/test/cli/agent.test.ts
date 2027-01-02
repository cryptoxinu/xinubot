import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BEHIND, twoModels } from '../../../daemon/test/support/two-models.ts';
import { Xinu } from '../support/xinu.ts';

test('cli.agent: what a bot works with, how sparing it is, and no key that costs money is opened from here', async (t) => {
  const d = await twoModels(t, [], [BEHIND]);
  const xinu = new Xinu(t);
  await xinu.pair(d.host.port('pairing').begin().qr);
  const shown = await xinu.run(['agent', 'primary']);
  assert.equal(shown.exit, 0, shown.err);
  const [first, ...agents] = shown.out.trim().split('\n');
  assert.equal(first, 'Any agent that you allow can answer.');
  assert.equal(agents.length, 2);
  for (const line of agents) assert.match(line, /^acc_\S+ {2}.* {2}paid by use/);

  const sparing = await xinu.run(['agent', 'primary', 'efficient']);
  assert.equal(sparing.exit, 0, sparing.err);
  assert.match(sparing.out, /Small work goes to a small model\./);
  assert.doesNotMatch((await xinu.run(['agent', 'primary', 'full'])).out, /small model/);

  const paid = await xinu.run(['agent', 'primary', 'Another key']);
  assert.notEqual(paid.exit, 0);
  assert.match(paid.err, /\S/);
  const nobody = await xinu.run(['agent', 'primary', 'nobody']);
  assert.notEqual(nobody.exit, 0);
  assert.match(nobody.err, /no sign-in of yours is called nobody/);
  const { json } = await xinu.run(['agent', 'primary', '--json']);
  assert.deepEqual(json[0]?.['agent'], {
    ...{ elsewhere: false, efficient: false },
    words: 'Any agent that you allow can answer.',
  });
});
