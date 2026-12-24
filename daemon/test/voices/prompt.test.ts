import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { toolTokens } from '../../src/prompt/estimate.ts';
import { modelSchema } from '../../src/tools/schema.ts';
import { firstName } from '../../src/voices/prompt.ts';
import { voicesStart } from '../support/voices-start.ts';

const mira = { handle: 'mira@holt.example', kind: 'to' };
const args = (more = {}) => ({
  channel: 'mail',
  brief: 'the plan comes tomorrow',
  subject: 'plan',
  recipients: [mira],
  ...more,
});
const TEXT = 'The plan comes tomorrow, and I will send it to you then.';
const front =
  '---\nchannel: mail\naudience: customer\nsource: owner_written\ndate: 2026-10-01\nlanguage: en\n---\n';

test('prompt.cache: two drafts of one kind share their beginning to the byte, and no phrase to avoid is in it', async (t) => {
  const x = await voicesStart(t);
  x.person({ name: 'Mira Holt', handles: [mira.handle], audience: 'customer' });
  x.put({
    'owner/voices/work-partner/exemplars/mail-new/a.md': `${front}The walls are dry, so we go on with the floor.\n`,
  });
  x.writes(TEXT);
  const d = await x.draft(args());
  const [before] = [x.wrote().system];
  assert.ok(before.includes('The walls are dry'));
  // A correction of the owner is new with every draft, so it stands behind what is kept.
  await x.tap(d, { action: 'edit', rev: 1, text: 'Hi Mira,\n\nYou get the plan tomorrow.\n\nThanks' });
  x.writes('You get the key tomorrow.');
  await x.draft(args({ brief: 'the key comes tomorrow', points: ['ten in the morning'] }));
  const after = x.writing.slice(-2);
  assert.equal(x.wrote().system, before);
  assert.ok(
    after.every((r) => r.system.length === 1 && r.system[0]?.cacheMark === true && r.tools.length === 0),
  );
  for (const phrase of ['delve', 'leverage', 'reach out', 'finds you well', 'happy to help'])
    assert.ok(!before.toLowerCase().includes(phrase), phrase);
});

test('prompt.layout: the rules and the order of the request are those of the plan', async (t) => {
  const x = await voicesStart(t);
  x.person({ name: 'Mira Holt', handles: [mira.handle], audience: 'customer' });
  const plan = readFileSync(join(import.meta.dirname, '../../../docs/plan/lanes/L13-voices.md'), 'utf8');
  const [, rules = ''] = /\*\*Prompt layout\.\*\*[^\n]*\n```\n([\s\S]*?)<voice>/.exec(plan) ?? [];
  const messages = [{ id: 'm1', from: mira.handle, at: 1, text: 'When does the plan come to us?' }];
  const thread = x.channel.thread('mail', 'work', {
    conversation: 'c1',
    subject: 'the house',
    people: [],
    messages,
  });
  x.channel.own.set(mira.handle, ['Mira, the walls are dry and we can go on with the floor']);
  x.writes('Mira, the plan "A 12" comes tomorrow');
  await x.draft(args({ thread, subject: undefined, points: ['at noon'], verbatim: ['A 12'] }));
  const { system, user } = x.wrote();
  assert.ok(rules.length > 500 && system.startsWith(rules.trim()));
  assert.match(system, /<voice>[\s\S]*<\/voice>\n<habits>[\s\S]*<\/habits>/);
  const names = [
    ...user.matchAll(
      /^(NOW|CHANNEL|TASK|TO|LANGUAGE|SUBJECT|LENGTH|OPEN-CLOSE|BRIEF|POINTS|VERBATIM|<own_last>|<thread>)/gm,
    ),
  ];
  assert.deepEqual(
    names.map(([name]) => name),
    [
      ...[
        'NOW',
        'CHANNEL',
        'TASK',
        'TO',
        'LANGUAGE',
        'SUBJECT',
        'LENGTH',
        'OPEN-CLOSE',
        'BRIEF',
        'POINTS',
        'VERBATIM',
      ],
      ...['<own_last>', '<thread>'],
    ],
  );
  assert.ok(!user.includes(mira.handle.split('@')[0] === 'mira' ? 'TO mira@' : ''), 'names and no addresses');
});

test('prompt.names: a greeting has the first name, and a title is never dropped from the last one', () => {
  const names: [string | undefined, string | null][] = [
    ['Dana Whitfield', 'Dana'],
    ['Mrs Calder', 'Mrs Calder'],
    ['Dr. Anna Amari', 'Dr. Amari'],
    ['Herr Vogel', 'Herr Vogel'],
    ['Drew Berg', 'Drew'],
    ['+12125550101', null],
    [undefined, null],
  ];
  for (const [name, greeted] of names) assert.equal(firstName(name), greeted, name);
});

test('prompt.tool: the tool is short, as it stands in every prompt', async (t) => {
  const x = await voicesStart(t);
  const tool = x
    .port('toolRegistry')
    .all()
    .find((o) => o.name === 'draft_message');
  assert.ok(tool !== undefined);
  const tokens = toolTokens([modelSchema(tool)]);
  assert.ok(tokens <= 300, String(tokens));
});

test('voices.files: a file that cannot be used is told once, and the voice stays as it was', async (t) => {
  const x = await voicesStart(t);
  x.person({ name: 'Mira Holt', handles: [mira.handle], audience: 'customer' });
  x.writes(TEXT);
  const { voiceVersion } = await x.draft(args());
  // Each file is checked as it is written. That a voice of the map is not there shows only when they are read together.
  const shipped = readFileSync(join(import.meta.dirname, '../../../recipes/voices/audiences.yaml'), 'utf8');
  x.put({ 'owner/audiences.yaml': shipped.replaceAll('work-partner', 'work-nobody') });
  await x.wait(1);
  x.put({ 'owner/PROFILE.md': '# Owner\n\nMy name is Sam.\n' });
  await x.wait(1);
  const told = x.openCards('notice').filter((c) => JSON.stringify(c.body).includes('work-nobody'));
  assert.equal(told.length, 1);
  const d = await x.draft(args());
  assert.deepEqual([d.voice, d.voiceVersion], ['work-partner', voiceVersion]);
});

test('drafts.stale: a text that had to be written in another voice is written after a crash too', async (t) => {
  const x = await voicesStart(t);
  x.writes(TEXT);
  const d = await x.draft(args());
  assert.equal(d.voice, 'work-neutral');
  x.writes(new Error('gone'));
  await x.tap(d, { action: 'audience', scope: 'person', handle: mira.handle, audience: 'customer' });
  assert.equal(x.port('drafts').get(d.id).rev, 1);
  x.writes('You get the plan tomorrow, and I will bring it to you.');
  await x.crash();
  assert.equal(await x.h.need('voices'), 'ready');
  for (let i = 0; i < 200 && x.port('drafts').get(d.id).rev !== 2; i++) await x.wait(1);
  const e = x.port('drafts').get(d.id);
  assert.deepEqual([e.voice, e.rev], ['work-partner', 2]);
  assert.match(x.card(e).body.text, /You get the plan tomorrow/);
});
