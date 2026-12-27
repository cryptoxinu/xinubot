import assert from 'node:assert/strict';
import { appendFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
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
  shown,
  skillsOn,
  turnOn,
  waiting,
} from './support.ts';

const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
const loads = (name: string): Turn => ({
  events: [
    { tool_call: { name: 'tool_call', args: { op: 'call', name: 'skill', operation: 'load', args: { name } } } },
    { stop: 'tool_calls' },
  ],
});

test('daemon.plugin: from a folder to a bot that uses it, to a changed byte, to Remove', async (t) => {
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
  assert.equal(await d.ask(await d.thread(), 'When do I sow beans?'), 'succeeded', d.lines.slice(-8).join(''));
  assert.doesNotMatch(last(), /Sow the beans in May/);

  // Two skills with one signature. The bot reads one as words of a stranger, and its program is not yet to be had.
  await turnOn(d, report, 'sowing', 'watering');
  assert.deepEqual(await skillsOn(d), ['garden-helper:sowing', 'garden-helper:watering']);
  assert.equal(await d.ask(await d.thread(), 'When do I sow beans?'), 'succeeded', d.lines.slice(-8).join(''));
  assert.match(last(), /Sow the beans in May/);
  assert.match(last(), /scriptsNotYet/);
  assert.match(last(), /not_built/);
  assert.doesNotMatch(last(), /the-words-of-the-hook/);
  // Its own description is a stranger's too, and no prompt holds it.
  assert.ok(!d.server.calls().some((c) => JSON.stringify(c).includes('Does watering.')));
  d.script.check();

  // One byte on the disk, and it is off from the next start on.
  await d.stop();
  appendFileSync(join(d.root, 'extensions/garden-helper', report.digest, 'skills/sowing/scripts/count.sh'), '#');
  const next = await wholeDaemon(t, [], { root: d.root, swap: onOneDisk });
  assert.equal(await next.host.need('extensions'), 'ready', next.lines.slice(-8).join(''));
  assert.deepEqual(await skillsOn(next), []);
  assert.equal(notices(next).length, 1);
  // Its folder still holds what the owner signed, so one more signature brings it back.
  const [asked, ...more] = await waiting(next);
  assert.deepEqual([asked?.kind, more.length], ['extension', 0]);
  assert.match(await accept(next, asked?.id), new RegExp(`Its digest: ${report.digest}`));
  assert.deepEqual((await shown(next)).map((p) => p.state), ['installed']);
  assert.deepEqual(copies(next), [`garden-helper/${report.digest}`]);
  assert.deepEqual(await skillsOn(next), []);

  await next.phone.change('DELETE', '/extensions/garden-helper', {});
  assert.deepEqual([copies(next), await shown(next)], [[], []]);
  assert.ok(!existsSync(join(next.root, 'extensions/garden-helper')));
  assert.deepEqual(next.rows('SELECT id FROM extensions'), []);
  assert.deepEqual(next.rows("SELECT key FROM policy_items WHERE key LIKE 'skill:garden%' AND value <> 'null'"), []);
});
