import assert from 'node:assert/strict';
import { test } from 'node:test';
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
  assert.deepEqual(batches, [{
    space: 'personal', channel: 'x', audience: 'public',
    items: [{ at: own.at, text: own.text, conversation: `x:${x.account}:${own.id}`, reply: false }],
  }]);
  assert.equal(x.booked().at(-1)?.micro, 15_000);
  assert.equal(x.d.script.seen.length, before);
  assert.deepEqual(x.x.writes(), []);
});

test('x.samples: a phone imports posts as proposals only and never trains a neutral voice', async (t) => {
  const x = await xDesk(t);
  await x.draft('There will be cake.');
  x.x.add({ by: x.me, text: 'The evening sun is out again.' });
  const before = x.d.script.seen.length;
  const input = { account: x.account, space: 'personal' };
  const made = await x.d.phone.change('POST', '/imports', { kind: 'samples', input });
  const read = () => x.d.phone.call('GET', `/imports/${String(made['importId'])}`);
  let seen = await read();
  for (let n = 0; n < 200 && seen['state'] === 'reading'; n += 1) seen = await read();
  assert.equal(seen['state'], 'ready', JSON.stringify(seen));
  assert.deepEqual(seen['report'], { account: x.account, batches: [{ audience: 'public', read: 1, offered: [], noVoice: true }] });
  assert.equal(x.d.script.seen.length, before);
  assert.equal(x.booked().at(-1)?.micro, 5_000);
});
