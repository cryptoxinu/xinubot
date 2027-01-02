import assert from 'node:assert/strict';
import { chmodSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { goesOnAfter, saidIn, sends, waitsForModel } from '../support/model-away.ts';
import { modelOnSocket, ownFolder } from '../support/model-socket.ts';
import { accountId } from '../support/sign-in.ts';
import { askFor, says, setting, signs } from '../support/strangers.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const HOUR_MS = 3_600_000;

test('journey.socket: the owner signs a model on a socket on the phone, and a private talk of "This Mac only" is answered there', async (t) => {
  const folder = ownFolder(t);
  const socket = join(folder, 'model.sock');
  const home = { id: 'H', label: 'At home', slug: 'home', wire: 'openai_compatible', model: 'own' } as const;
  const d = await wholeDaemon(t, [says('Only here.'), says('Here again.')], { signIns: [home] });
  // What its settings say after the owner has set it up on a socket.
  d.store.tx((x) => {
    x.prepare(
      `UPDATE accounts SET config = json_set(json_remove(config, '$.provider.baseUrl', '$.provider.keyName'),
         '$.provider.socket', ?, '$.provider.auth', 'none') WHERE id = ?`,
    ).run([socket, accountId(home.id)]);
    x.prepare("DELETE FROM policy_items WHERE key = 'personal/home'").run();
  });
  const entry = (at: string): JsonObject => ({
    ...{ kind: 'provider_entry', key: 'personal/home' },
    value: {
      ...{ slug: 'home', kind: 'model', dataClasses: ['public', 'personal'], trains: 'no', socket: at },
      ...{ models: [{ model: 'own', role: 'primary' }], profiles: { [accountId(home.id)]: true } },
    },
  });

  // A place that others can use is refused before there is anything to sign.
  chmodSync(folder, 0o770);
  await assert.rejects(askFor(d.phone, entry(socket)), { code: 'provider_not_allowed' });
  assert.deepEqual(d.rows("SELECT id FROM proposals WHERE state = 'open'"), []);
  chmodSync(folder, 0o700);

  const server = await modelOnSocket(t, socket, d.server);
  await signs(d, d.phone, entry(socket));
  await askFor(d.phone, setting('local_only.personal', true));
  assert.equal(await d.ask(await d.thread(), 'A private word.'), 'succeeded', d.lines.slice(-8).join(''));
  assert.ok(server.opened() > 0);
  assert.deepEqual(
    d.script.seen.map((s) => s.provider),
    ['home'],
  );

  // Without it nobody answers, and no vendor hears a word.
  await server.close();
  rmSync(socket, { force: true });
  const run = await sends(d, await d.thread(), 'Another private word.');
  await waitsForModel(d, run);
  assert.equal(d.script.seen.length, 1);

  // The order is not lost: once the model is there again it answers, and still nobody else.
  await modelOnSocket(t, socket, d.server);
  await goesOnAfter(d, run, HOUR_MS);
  assert.deepEqual(saidIn(d, run), ['Here again.']);
  assert.deepEqual(
    d.script.seen.map((s) => s.provider),
    ['home', 'home'],
  );
});
