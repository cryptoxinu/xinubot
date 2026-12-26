import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { PROTOCOL } from '@xinu/proto/wire';
import { HOST_LINK } from '../../../daemon/test/support/link-way.ts';
import { program } from '../../../daemon/test/support/program.ts';
import { until } from '../../../daemon/test/support/scripted-client.ts';
import { tempRoot } from '../../../daemon/test/support/temp-store.ts';
import { Client, Connection } from '../../src/client.ts';
import { KeyFile } from '../../src/keys.ts';
import { Xinu } from '../support/xinu.ts';

test('cli.socket: a daemon without a port is reached over its socket, also after a crash', async (t) => {
  const data = tempRoot(t);
  let daemon = program(t, data, null);
  await daemon.says('"step":"work"');
  const { qr } = await daemon.helper.call('daemon.pairing_begin', { link: HOST_LINK });

  const elsewhere = new Xinu(t);
  const lost = await elsewhere.run(['pair'], `${qr}\nyes\n`);
  assert.equal(lost.exit, 1);
  assert.match(lost.err, /on its Mac/, 'a code for phones names no way for another computer');
  const forged = JSON.stringify({ ...(JSON.parse(qr) as object), link: undefined, host: 'xinu' });
  assert.equal((await elsewhere.run(['pair'], `${forged}\nyes\n`)).exit, 2);

  const xinu = new Xinu(t, { data });
  await xinu.pair(qr);
  const kept = JSON.parse(readFileSync(join(xinu.folder, 'device.json'), 'utf8')) as { host: string };
  assert.equal(kept.host, 'xinu');
  const thread = (await xinu.run(['new', 'primary', 'work'])).out.trim();
  const chat = xinu.start('chat', thread, '--json');
  const heard = (text: string): boolean => chat.out().includes(text);
  for (let there = false; !there;) {
    const { json } = await xinu.run(['devices', '--json']);
    there = json[0]?.['presence'] !== 'offline';
  }
  assert.equal((await xinu.run(['send', thread], 'first words')).exit, 0);
  await until(() => heard('first words'), 'the message on the stream');

  daemon.process.kill('SIGKILL');
  await daemon.ended;
  assert.equal((await xinu.run(['send', thread], 'nobody hears this')).exit, 3);
  daemon = program(t, data, null);
  await daemon.says('"step":"work"');
  assert.equal((await xinu.run(['send', thread], 'second words')).exit, 0);
  await until(() => heard('second words'), 'what came after the crash');
  daemon.process.kill('SIGTERM');
  assert.equal(await daemon.ended, 0);
});

test('cli.socket: a data folder whose path is too long for a socket is said, and not a daemon that is silent', async (t) => {
  const before = process.env['XINU_DATA'];
  t.after(() => {
    if (before === undefined) delete process.env['XINU_DATA'];
    else process.env['XINU_DATA'] = before;
  });
  process.env['XINU_DATA'] = join(tempRoot(t), 'x'.repeat(100));
  await assert.rejects(new Connection('xinu', () => true).hello(), { exit: 3, message: /too long/ });
});

test('cli.socket: what an older daemon does not know is left out, or refused before anything is sent', async (t) => {
  const data = tempRoot(t);
  const daemon = program(t, data, null);
  await daemon.says('"step":"work"');
  const { qr } = await daemon.helper.call('daemon.pairing_begin', { link: HOST_LINK });
  const xinu = new Xinu(t, { data });
  await xinu.pair(qr);
  const before = process.env['XINU_DATA'];
  t.after(() => {
    if (before === undefined) delete process.env['XINU_DATA'];
    else process.env['XINU_DATA'] = before;
  });
  process.env['XINU_DATA'] = data;
  const since = PROTOCOL.max + 1;
  const client = new Client(new KeyFile(xinu.folder).read(), () => undefined, [
    { route: 'POST /threads', at: ['mood'], since },
    { route: 'POST /pause', at: [], since },
  ]);
  t.after(() => client.close());
  const thread = { bot: 'primary', space: 'work' };
  // The daemon refuses a field that it does not know, so this says that it was left out.
  await client.change('/threads', { ...thread, mood: 'calm' });
  await assert.rejects(client.change('/threads', { ...thread, smell: 'x' }), { code: 'invalid_argument' });
  await assert.rejects(client.change('/pause'), { message: /update Xinu Bot on your Mac first/ });
  daemon.process.kill('SIGTERM');
  assert.equal(await daemon.ended, 0);
});
