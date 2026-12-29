import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { HouseActAnswer } from '@xinu/proto';
import type { WholeDaemon } from '../support/whole-daemon.ts';
import { runningHouse } from './support/program.ts';
import { act, pair, view, withHouse } from './support/with-daemon.ts';

/** Every byte of the data folder and of the log. */
const everything = (d: WholeDaemon): string =>
  readdirSync(d.root, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => readFileSync(join(f.parentPath, f.name), 'latin1'))
    .concat(d.lines)
    .join('\n');

test('daemon.house_phone_pairs: the iPhone takes a new device in, and the server joins with the code of the window that the system opened', async (t) => {
  const { d, home } = await withHouse(t);
  const lamp = await home.lamp('New lamp');
  // The system of the iPhone is a controller of its own: here it is one more program with a memory of its own.
  const system = await runningHouse(t, { house: home });
  await system.ask('pair', { proof: { code: lamp.code } });
  assert.equal(lamp.controllers, 1);
  const code = await lamp.opensForOneMore();
  assert.match(code, /^MT:/);

  // All that the app sends is this code. No key of a home is made on the phone or comes to it.
  const said = await pair(d, code);
  assert.equal(said.state, 'added', said.words);
  assert.equal(lamp.controllers, 2, 'one more, and the first one stays');
  const house = await view(d);
  const [part] = house.parts;
  assert.ok(part !== undefined);
  for (const key of system.secrets.held.values())
    assert.ok(!JSON.stringify(house).includes(Buffer.from(key).toString('base64')));
  assert.ok(!everything(d).includes(code), 'the code is written down nowhere');

  // The server holds it by itself: the iPhone can be gone.
  await system.stop();
  const tap = { part: part.id, ability: 'power', value: 'on', tTap: Date.now() };
  assert.equal((await act<HouseActAnswer>(d, tap)).outcomes[0]?.result, 'confirmed');
  assert.equal(lamp.is('onOff')['onOff'], true);
});
