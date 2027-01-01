import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, NewBotAnswer } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { wholeDaemon } from '../../../daemon/test/support/whole-daemon.ts';
import { Xinu } from '../support/xinu.ts';

test('cli.share: a link goes out with one command and comes in with another, and the owner signs in the app', async (t) => {
  const d = await wholeDaemon(t, []);
  assert.equal(await d.host.need('bots'), 'ready', d.lines.slice(-8).join(''));
  await d.thread();
  const { proposal } = (await d.phone.change('POST', '/bots', {
    ...{ name: 'Airfare', job: 'Find cheap flights.', spaces: ['personal'] },
    look: { shape: 'drop', colour: 'sky' },
  })) as unknown as NewBotAnswer;
  const sign = (p: NewBotAnswer['proposal']) =>
    d.phone.change('POST', `/proposals/${p.id}/resolve`, {
      decision: 'accept',
      authority: d.phone.own({
        ...{ kind: 'proposal', proposalId: p.id, diffDigest: sha256Hex(p.diff), confirmReplace: false },
      }) as unknown as JsonObject,
    });
  await sign(proposal);
  const xinu = new Xinu(t);
  await xinu.pair(d.host.port('pairing').begin().qr);

  const shared = await xinu.run(['share', 'airfare']);
  assert.equal(shared.exit, 0, shared.err);
  assert.match(shared.out, /^xinu:\/\/share\/bot\/[\w-]+\n$/, 'the link alone, for the next program');
  assert.match(shared.err, /What it is told:\n {2}Find cheap flights\./);
  const { json } = await xinu.run(['share', 'airfare', '--json']);
  const [all] = json;
  assert.equal(`${String(all?.['link'])}\n`, shared.out);

  const open = (): number =>
    d.rows("SELECT id FROM proposals WHERE kind = 'recipe' AND state = 'open'").length;
  const ops = () => d.rows('SELECT * FROM client_ops ORDER BY rowid');
  const before = ops();
  const seen = await xinu.run(['import', 'preview'], shared.out);
  assert.equal(seen.exit, 0, seen.err);
  assert.match(seen.out, /^Airfare: Find cheap flights\./);
  assert.match(seen.out, /Somebody else wrote this bot\./);
  assert.equal(open(), 0, 'a look asks for nothing');
  assert.deepEqual(ops(), before, 'and nothing of it is kept');

  const link = shared.out.trim();
  const added = await xinu.run(['import', link, '--name', 'Flights', '--op', 'one']);
  assert.equal(added.exit, 0, added.err);
  assert.match(added.out, /sign, and flights is there\./);
  assert.equal(open(), 1);
  await xinu.run(['import', link, '--name', 'Flights', '--op', 'one']);
  assert.equal(open(), 1, 'the same id asks once');
  const now = (await d.phone.call('GET', '/bots')) as unknown as { bots: { slug: string }[] };
  assert.ok(!now.bots.some((b) => b.slug === 'flights'), 'nothing is there without a signature');

  const fromFile = await xinu.run(['import', '--json'], String(all?.['file']));
  assert.equal(fromFile.exit, 0, fromFile.err);
  const [answer = assert.fail('there is no answer')] = fromFile.json as unknown as NewBotAnswer[];
  await sign(answer.proposal);
  const { bots } = (await d.phone.call('GET', '/bots')) as unknown as { bots: { slug: string }[] };
  assert.ok(bots.some((b) => b.slug === answer.slug));

  assert.equal((await xinu.run(['import', 'hello'])).exit, 1);
  assert.equal((await xinu.run(['share', 'airfare', '--name', 'x'])).exit, 2);
});
