import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AUDIENCES, shippedVoices } from '../../src/voices/load.ts';
import { isHeldOut } from '../../src/voices/samples.ts';
import { sampleSource } from '../../src/voices/ports.ts';
import { xDesk } from '../support/x-desk.ts';

test('x.samples: only recent original words by the owner are offered to the public voice', async (t) => {
  const x = await xDesk(t);
  await x.draft('There will be cake.');
  const then = x.d.host.clock.now() - 60_000;
  const outside = x.x.add({ by: x.other, text: 'Will it rain?' });
  x.x.add({ by: x.me, text: 'A post from long ago.', at: then - 1 });
  x.x.add({ by: x.me, text: 'Somebody else said this.', quotes: outside.id });
  const own = x.x.add({ by: x.me, text: 'The evening sun is out again.', at: then + 1 });
  const before = x.d.script.seen.length;
  const samples = sampleSource('x') ?? assert.fail('X has no sample source');
  const batches = await samples({ id: x.account, kind: 'x', label: 'X' }, { since: then, limit: 10 });
  assert.deepEqual(batches, [
    {
      space: 'personal',
      channel: 'x',
      audience: 'public',
      items: [{ at: own.at, text: own.text, conversation: `x:${x.account}:${own.id}`, reply: false }],
    },
  ]);
  assert.equal(x.booked().at(-1)?.micro, 15_000);
  assert.equal(x.d.script.seen.length, before);
  assert.deepEqual(x.x.writes(), []);
});

test('x.samples: a phone imports posts as proposals only and never trains a neutral voice', async (t) => {
  const x = await xDesk(t);
  await x.draft('There will be cake.');
  let conversation = 1;
  while (isHeldOut(`x:${x.account}:${conversation}`)) conversation++;
  x.x.add({ by: x.me, text: 'The evening sun is out again.', conversation: String(conversation) });
  const before = x.d.script.seen.length;
  const input = { account: x.account, space: 'personal' };
  const readPosts = async (): Promise<unknown> => {
    const made = await x.d.phone.change('POST', '/imports', { kind: 'samples', input });
    const id = made['importId'];
    assert.ok(typeof id === 'string');
    const read = () => x.d.phone.call('GET', `/imports/${id}`);
    let seen = await read();
    for (let n = 0; n < 200 && seen['state'] === 'reading'; n += 1) seen = await read();
    assert.equal(seen['state'], 'ready', JSON.stringify(seen));
    return seen['report'];
  };
  assert.deepEqual(await readPosts(), {
    account: x.account,
    batches: [{ audience: 'public', read: 1, offered: [], noVoice: true }],
  });
  assert.equal(x.booked().at(-1)?.micro, 5_000);

  const shipped = shippedVoices().get(AUDIENCES) ?? assert.fail();
  const text = shipped.replace(
    '\nmap:',
    [
      '',
      '  - { slug: public, description: Everybody, words: [] }',
      'map:',
      "  - { space: personal, channel: '*', audience: public, voice: personal-friend }",
    ].join('\n'),
  );
  x.d.store.tx((tx) =>
    x.d.host.port('homeRepo').commitIn(tx, {
      ...{ verb: 'edit', files: [{ path: AUDIENCES, text }], origin: 'owner' },
      actor: { kind: 'system', job: 'test' },
    }),
  );
  const report = await readPosts();
  const [proposal] = x.d.rows("SELECT change, state FROM proposals WHERE kind = 'exemplar'");
  assert.equal(proposal?.['state'], 'open', JSON.stringify(report));
  assert.match(String(proposal?.['change']), /The evening sun is out again/);
  assert.equal(x.d.script.seen.length, before);
  assert.deepEqual(x.x.writes(), []);
});
