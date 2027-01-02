import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ANTIGRAVITY } from '../../../daemon/src/runtime/antigravity-plan/open.ts';
import { claudePlanModule } from '../../../daemon/src/runtime/claude-plan/module.ts';
import {
  GOOD_CODE,
  ODD_CODE,
  PAGE,
  PLATFORM,
  askedOf,
  fromRegistry,
  pinnedClaude,
} from '../../../daemon/test/support/claude-program.ts';
import { wholeDaemon } from '../../../daemon/test/support/whole-daemon.ts';
import { Xinu } from '../support/xinu.ts';

test('cli.runtime: the owner sets the Claude plan up from a command line, and a node may do none of it', async (t) => {
  // With its switch off the other agent is no program that the command line knows.
  const was = ANTIGRAVITY.open;
  t.after(() => (ANTIGRAVITY.open = was));
  ANTIGRAVITY.open = false;
  const pins = await pinnedClaude(t);
  const d = await wholeDaemon(t, [], {
    swap: (m, root) =>
      m.name === 'claude-plan'
        ? claudePlanModule({ dataDir: root, platform: PLATFORM, pins, fetchTarball: fromRegistry })
        : m,
  });
  const xinu = new Xinu(t);
  await xinu.pair(d.host.port('pairing').begin().qr);

  const node = d.device('node');
  node.id = 'dev_00000000000000000000000NDE';
  node.epoch = 1;
  node.daemonPub = d.phone.daemonPub;
  d.store.tx((tx) =>
    tx
      .prepare(
        `INSERT INTO devices (id, name, kind, host_installed, state, sign_pub, sign_key_id, namespaces, capabilities,
           last_seen_at, created_at) VALUES (?, 'A node', 'node', 0, 'enrolled', ?, ?, '[]', '[]', 0, 0)`,
      )
      .run([node.id, node.sign.publicKey, node.sign.keyId]),
  );
  const mayNot = { code: 'policy_blocked' };
  await assert.rejects(node.call('GET', '/runtime/status'), mayNot);
  await assert.rejects(node.call('POST', '/runtime/install/claude'), mayNot);
  await assert.rejects(node.change('POST', '/models/doors/claude-plan', {}), mayNot);

  const before = await xinu.run(['runtime', 'status']);
  assert.match(before.out, /the claude program is not installed; run xinu runtime install claude/);
  assert.equal((await xinu.run(['runtime', 'install', 'gemini'])).exit, 2);
  const off = await xinu.run(['runtime', 'install', 'antigravity']);
  assert.match(off.err, /no program antigravity/);
  const installed = await xinu.run(['runtime', 'install', 'claude']);
  assert.equal(installed.exit, 0, installed.err);
  assert.match(installed.out, /the claude program is installed\n$/);

  // The page comes first, and each code after it. The second one is right.
  const login = await xinu.run(['runtime', 'login', 'claude'], `${ODD_CODE}\n${GOOD_CODE}\n`);
  assert.equal(login.exit, 0, login.err);
  assert.ok(login.out.includes(PAGE));
  assert.match(login.out, /That code did not fit/);
  assert.match(login.out, /Claude plan: signed in as o…@example\.test\. Now say in the app/);
  const again = await xinu.run(['runtime', 'login', 'claude', '--json']);
  const [signIn] = again.json.map((x) => x['signIn'] as { id: string; state: string });
  assert.equal(signIn?.state, 'works', 'whoever is signed in gets no second account');
  await assert.rejects(node.change('POST', `/models/sign-ins/${signIn.id}`, { act: 'sign_out' }), mayNot);

  // A key and an address are handed over in the app alone, by whichever way the command line asks.
  const cli = d.device('cli');
  await cli.pair(d.host.port('pairing').begin().qr);
  await assert.rejects(cli.change('POST', '/models/doors/claude-key', {}), mayNot);
  await assert.rejects(cli.change('DELETE', `/models/sign-ins/${signIn.id}`, {}), mayNot);

  const root = join(d.root, 'claude', 'logins');
  const logout = await xinu.run(['runtime', 'logout', 'claude']);
  assert.equal(logout.out, 'Claude plan: Nobody is signed in\n', logout.err);
  assert.equal(askedOf(root).at(-1), `auth logout ${signIn.id}`);
  assert.equal(existsSync(join(root, signIn.id)), false);
  const nobody = await xinu.run(['runtime', 'logout', 'claude']);
  assert.deepEqual([nobody.exit, nobody.err], [1, 'xinu: nobody is signed in at Claude\n']);
});
