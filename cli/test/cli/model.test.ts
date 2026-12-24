import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BEHIND, fails, fixed, says, second, twoModels } from '../../../daemon/test/support/two-models.ts';
import { Xinu } from '../support/xinu.ts';

test('cli.model: which model answers and why, and of each sign-in what is left, also when nobody knows', async (t) => {
  const d = await twoModels(t, [says('fake'), fails(), says('other')], [BEHIND]);
  const xinu = new Xinu(t);
  await xinu.pair(d.host.port('pairing').begin().qr);
  const id = await d.thread();
  await d.ask(id, 'One');
  const before = await xinu.run(['model']);
  assert.equal(before.exit, 0, before.err);
  const [first, one = '', two = ''] = before.out.split('\n');
  assert.equal(first, 'main, because it is what this space is set up with.');
  assert.match(
    one,
    /^A key \(fake\): ok; what is left is unknown; today 1 request, [\d,]+ tokens, \$0\.\d\d;/,
  );
  assert.match(two, /^Another key \(other\): ok; what is left is unknown; today 0 requests, 0 tokens/);

  await d.ask(id, 'Two');
  const { out } = await xinu.run(['model']);
  assert.match(out, /^second, because main cannot take more now\. main is back /);
  assert.match(out, /A key \(fake\): cooling; free again \d{4}-/);

  await d.phone.change('POST', '/models/choice', {
    ...{ role: 'talk', scope: 'thread', id, choice: fixed(second) },
  });
  const { json } = await xinu.run(['model', id, '--json']);
  assert.equal((json[0]?.['model'] as { why: string }).why, 'second, because you chose it for this talk.');
  assert.equal(json.length, 3);
  assert.equal((await xinu.run(['model', id, 'second'])).exit, 2, 'it changes nothing');
  d.script.check();
});
