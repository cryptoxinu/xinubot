import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ExtensionsAnswer } from '@xinu/proto';
import { closedWork } from '../support/closed-work.ts';
import { accountId } from '../support/policy-start.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { onOneDisk } from '../support/open-folder.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';
import {
  TWO,
  accept,
  copies,
  importFolder,
  lab,
  notices,
  rights,
  shown,
  skillsOn,
  touch,
  turnOn,
  waiting,
} from './support.ts';

const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
const loads = (name: string): Turn => ({
  events: [
    {
      tool_call: {
        name: 'tool_call',
        args: { op: 'call', name: 'skill', operation: 'load', args: { name } },
      },
    },
    { stop: 'tool_calls' },
  ],
});

test('daemon.plugin: from a folder to a bot that uses it, to a changed byte, to Remove', async (t) => {
  closedWork(t);
  const x = await lab(t, [
    ...[loads('garden-helper:sowing'), says('It is not there.')],
    ...[loads('garden-helper:sowing'), says('In May.')],
  ]);
  const { d } = x;
  const last = (): string => JSON.stringify(d.server.calls().at(-1));

  // The owner chooses a folder. The card waits, and nothing works.
  const { state, report } = await importFolder(x, 'garden', TWO);
  assert.equal(state, 'ready', JSON.stringify(report));
  const [card] = d.rows("SELECT body FROM cards WHERE kind = 'proposal' AND state = 'open'");
  assert.match(String(card?.['body']), /Install the plug-in/);
  await accept(d, report.proposalId);
  assert.deepEqual(await skillsOn(d), []);
  assert.equal(
    await d.ask(await d.thread(), 'When do I sow beans?'),
    'succeeded',
    d.lines.slice(-8).join(''),
  );
  assert.doesNotMatch(last(), /Sow the beans in May/);

  // Two skills with one signature. The bot reads one as words of a stranger, and its program is not yet to be had.
  await turnOn(d, report, 'sowing', 'watering');
  assert.deepEqual(await skillsOn(d), ['garden-helper:sowing', 'garden-helper:watering']);
  assert.equal(
    await d.ask(await d.thread(), 'When do I sow beans?'),
    'succeeded',
    d.lines.slice(-8).join(''),
  );
  assert.match(last(), /Sow the beans in May/);
  assert.match(last(), /scriptsNotYet/);
  assert.match(last(), /not_built/);
  assert.doesNotMatch(last(), /the-words-of-the-hook/);
  // Its own description is a stranger's too, and no prompt holds it.
  assert.ok(!d.server.calls().some((c) => JSON.stringify(c).includes('Does watering.')));
  d.script.check();

  // One byte on the disk, and it is off from the next start on.
  await d.stop();
  touch(d, report, 'skills/sowing/scripts/count.sh');
  const next = await wholeDaemon(t, [], { root: d.root, swap: onOneDisk });
  assert.equal(await next.host.need('extensions'), 'ready', next.lines.slice(-8).join(''));
  assert.deepEqual(await skillsOn(next), []);
  assert.equal(notices(next).length, 1);
  // Its folder still holds what the owner signed, so one more signature brings it back.
  const [asked, ...more] = await waiting(next);
  assert.deepEqual([asked?.kind, more.length], ['extension', 0]);
  assert.match(await accept(next, asked?.id), new RegExp(`Its digest: ${report.digest}`));
  assert.deepEqual(
    (await shown(next)).map((p) => p.state),
    ['installed'],
  );
  assert.deepEqual(copies(next), [`garden-helper/${report.digest}`]);
  assert.deepEqual(await skillsOn(next), []);

  await next.phone.change('DELETE', '/extensions/garden-helper', {});
  assert.deepEqual([copies(next), await shown(next)], [[], []]);
  assert.ok(!existsSync(join(next.root, 'extensions/garden-helper')));
  assert.deepEqual(next.rows('SELECT id FROM extensions'), []);
  assert.deepEqual(rights(next), []);
});

test('plug_in.leans: what is left when it goes is named before, a routine by its name and a connection to its server', async (t) => {
  const { d, ...x } = await lab(t, [loads('garden-helper:sowing'), says('In May.')]);
  const servers = { mcpServers: { beds: { url: 'https://beds.example/mcp' } } };
  const { report } = await importFolder({ d, ...x }, 'garden', {
    ...TWO,
    '.mcp.json': JSON.stringify(servers),
  });
  await accept(d, report.proposalId);
  await turnOn(d, report, 'sowing');
  const thread = await d.thread();
  assert.equal(await d.ask(thread, 'When do I sow beans?'), 'succeeded', d.lines.slice(-8).join(''));
  const leans = async () => (await shown(d)).map((p) => [p.routines, p.connections]);
  assert.deepEqual(await leans(), [[undefined, undefined]], 'what the owner asked themself is no routine');

  const other = await d.clients.device('phone').pair(d.host.port('pairing').begin().qr);
  d.store.tx((tx) => {
    const routine = tx.prepare(
      `INSERT INTO automations (bot, slug, file_sha, version, enabled, priority, provenance, unread_count, failure_count,
         budget_hits, holds, space, per_run_micro, per_day_micro, created_at, thread_id)
       VALUES ('primary', ?, 's', 1, 1, 'normal', 'user', 0, 0, 0, '[]', 'personal', 1, 1, 0, ?)`,
    );
    routine.run(['beds-in-the-morning', thread]);
    routine.run(['has-not-used-it', thread]);
    tx.prepare("UPDATE runs SET automation = 'beds-in-the-morning' WHERE thread_id = ?").run([thread]);
    const account = tx.prepare(
      `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
       VALUES (?, 'personal', 'mcp', ?, 'ok', 0, 1, 1, 1, ?, 0)`,
    );
    const at = (url: string): string =>
      JSON.stringify({
        server: new URL(url).host.replace('.', '-'),
        digest: 'x',
        definition: { kind: 'remote', url },
      });
    account.run([accountId('beds'), 'Beds', at('https://beds.example/other')]);
    account.run([accountId('else'), 'Else', at('https://else.example/mcp')]);
  });
  const connections = [{ id: accountId('beds'), name: 'Beds' }];
  assert.deepEqual(await leans(), [[['beds-in-the-morning'], connections]]);
  d.store.tx((tx) => tx.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([d.phone.id, thread]));
  assert.deepEqual(await leans(), [[['beds-in-the-morning'], connections]]);
  const { extensions } = (await other.call('GET', '/extensions')) as unknown as ExtensionsAnswer;
  assert.equal(extensions[0]?.routines, undefined, 'a routine of a private talk is told to no other device');

  await d.phone.change('DELETE', '/extensions/garden-helper');
  assert.equal(d.rows("SELECT id FROM accounts WHERE label = 'Beds'").length, 1, 'its connection stays');
});
