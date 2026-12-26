import assert from 'node:assert/strict';
import { duplexPair } from 'node:stream';
import { test } from 'node:test';
import { secretsOver, serveSecrets } from '../../src/house/local/secrets.ts';
import { WaysOut, sayWaysOut } from '../../src/house/local/ways-out.ts';
import { until } from '../support/scripted-client.ts';
import { secrets } from './support/program.ts';

test('house.ways_out: Xinu Host says every router beside the keys, again when it changes, and its end makes them unknown', async () => {
  const ways = new WaysOut();
  const [mine, theirs] = duplexPair();
  const keys = secretsOver(mine, ways);
  serveSecrets(theirs, secrets());
  assert.equal(ways.isOne('192.0.2.1'), null, 'nobody has said it yet');

  sayWaysOut(theirs, ['192.0.2.1', '2001:db8::1', 'fe80::1%en0']);
  await until(() => ways.isOne('192.0.2.1') === true, 'the first word');
  // The same address in another spelling, and a link-local one without its interface.
  for (const same of ['::ffff:192.0.2.1', '2001:DB8:0:0::1', 'fe80::1%en0', 'fe80:0::1'])
    assert.equal(ways.isOne(same), true, same);
  for (const other of ['192.0.2.2', '2001:db8::2', 'fe80::2%en0', 'fe80::1%en1'])
    assert.equal(ways.isOne(other), false, other);
  assert.equal(ways.isOne('router'), null, 'no address');
  await keys.secretStore('house.fabric', Buffer.from('key'));
  assert.deepEqual(await keys.secretRead('house.fabric'), Uint8Array.from(Buffer.from('key')));

  sayWaysOut(theirs, ['192.0.2.2']);
  await until(() => ways.isOne('192.0.2.2') === true, 'another router');
  assert.equal(ways.isOne('192.0.2.1'), false);
  sayWaysOut(theirs, []);
  await until(() => ways.isOne('192.0.2.2') === false, 'a network without a router');
  sayWaysOut(theirs, null);
  await until(() => ways.isOne('192.0.2.2') === null, 'not known');

  sayWaysOut(theirs, ['192.0.2.1']);
  await until(() => ways.isOne('192.0.2.1') === true, 'known again');
  theirs.destroy();
  mine.destroy();
  await until(() => ways.isOne('192.0.2.1') === null, 'Xinu Host has gone');
});

test('house.ways_out: one router whose address cannot be read makes the whole list unknown, wherever it stands', async () => {
  const good = ['192.0.2.1', '2001:db8::1', 'fe80::1%en0'];
  for (const bad of [
    '',
    '192.0.2',
    '192.0.2.1/24',
    '0300.0.2.1',
    'fe80::9',
    'fe80::9%',
    '2001:db8::zz',
    null,
  ])
    for (const at of [0, 1, 3]) {
      const ways = new WaysOut();
      const [mine, theirs] = duplexPair();
      secretsOver(mine, ways);
      sayWaysOut(theirs, good);
      await until(() => ways.isOne('192.0.2.1') === true, 'a list that can be read');
      sayWaysOut(theirs, good.toSpliced(at, 0, bad as string));
      await until(
        () => ways.isOne('192.0.2.1') === null,
        `the whole list is unknown with ${JSON.stringify(bad)} at ${at}`,
      );
      // Neither one of the good ones, nor one that would be let through as "no router".
      for (const one of [...good, '192.0.2.77'])
        assert.equal(ways.isOne(one), null, `${one} beside ${JSON.stringify(bad)}`);
      mine.destroy();
      theirs.destroy();
    }
});

test('house.ways_out: what is no list, or too long a one, is not known', () => {
  const long = Array.from({ length: 65 }, (_, i) => `192.0.2.${i}`);
  for (const bad of [['192.0.2.1', 7], long, {}, 'x']) {
    const ways = new WaysOut();
    ways.hear({ waysOut: ['192.0.2.1'] });
    ways.hear({ waysOut: bad });
    assert.equal(ways.isOne('192.0.2.1'), null, JSON.stringify(bad).slice(0, 60));
  }
  const ways = new WaysOut();
  ways.hear({ waysOut: ['192.0.2.1'] });
  ways.hear({ id: 1, value: null });
  assert.equal(ways.isOne('192.0.2.1'), true, 'an answer about a key says nothing of it');
  assert.equal(JSON.stringify(ways), '{}', 'it cannot be written down by mistake');
});
