import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { textTokens } from '../../src/prompt/estimate.ts';
import { digestOf, isSkillName, plainLine, readSkill, scriptsIn } from '../../src/skills/folder.ts';
import { frontOf } from '../../src/bots/front-matter.ts';
import { lineFromName } from '../../src/skills/listed.ts';
import { skillText } from '../support/skills-start.ts';
import { codeIs } from '../support/temp-store.ts';

const files = (o: Record<string, string>): Map<string, Uint8Array> =>
  new Map(Object.entries(o).map(([k, v]) => [k, Buffer.from(v)]));

test('spec-conformance: names', () => {
  for (const name of ['a', 'pdf-tools', 'a1-b2-c3', 'x'.repeat(64)]) assert.ok(isSkillName(name), name);
  for (const name of ['', '-a', 'a-', 'a--b', 'A', 'a_b', 'a b', 'ä', '../a', 'x'.repeat(65)])
    assert.ok(!isSkillName(name), name);
  assert.equal(readSkill(skillText('trip'), 'trip').name, 'trip');
  assert.throws(() => readSkill(skillText('trip'), 'trips'), codeIs('invalid_argument'));
});

test('spec-conformance: the fields of the public form, and what it does not know', () => {
  const text = [
    '\uFEFF---\r\nname: trip\r\ndescription: |',
    '  Plans a [trip](https://a.example/x)',
    '  with <b>care</b>.\r\nlicense: MIT\r\ncompatibility: any',
    'allowed-tools: "*"\nmetadata:\n  xinu-tools: "files  web_search"\n  xinu-spaces: work\n  xinu-when: "for a trip; when I leave"\n  xinu-not-for: a trip report\n  author: Ann\n  version: 2',
    'user-invocable: false\nmodel: huge\nhooks: { start: [run] }\n---\r\n\r\nBody.\r\n',
  ].join('\n');
  assert.deepEqual(readSkill(text), {
    ...{ name: 'trip', description: 'Plans a trip with care.', body: 'Body.' },
    ...{ declaredTools: ['files', 'web_search'], spaces: ['work'], off: false, onlyByName: false },
    ...{ when: ['for a trip', ' when I leave'], notFor: ['a trip report'] },
    hidden: { characters: 0, comments: 0 },
  });
  assert.equal(readSkill(skillText('a', 'x', '', 'metadata:\n  xinu-enabled: "false"\n')).off, true);
  assert.equal(readSkill(skillText('a', 'x', '', 'disable-model-invocation: true\n')).onlyByName, true);
  // Without quotes no strict reader takes this, and half of what is out there is written so.
  const loose = readSkill('---\nname: a\ndescription: Use when: the user asks # now\n---\n');
  assert.equal(loose.description, 'Use when: the user asks now');
});

test('spec-conformance: long and broken ones', () => {
  assert.equal([...readSkill(skillText('a', 'é'.repeat(1024))).description].length, 200);
  assert.equal(plainLine('one two three', 9), 'one two…');
  for (const text of [
    ...[
      '',
      'How.\n',
      '---\nname: a\n',
      '---\n- a\n---\n',
      '---\nname: a\n---\n',
      '---\nname: a\ndescription: ""\n---\n',
    ],
    ...[
      skillText('a', 'x'.repeat(1025)),
      '---\nname: [a\ndescription: x\n---\n',
      '---\nname: 1\ndescription: x\n---\n',
    ],
    ...[
      '---\nname: &a a\ndescription: *a\n---\n',
      `---\nname: a\n${'#'.repeat(20_000)}\ndescription: x\n---\n`,
    ],
  ])
    assert.throws(() => readSkill(text), codeIs('invalid_argument'), text.slice(0, 40));
});

test('spec-conformance: scripts and digests', () => {
  const reads = ['SKILL.md', 'a/b.md', 'x.txt', 'x.json', 'x.yaml', 'x.yml', 'x.csv', 'logo.PNG', 'LICENSE'];
  assert.deepEqual(scriptsIn(files(Object.fromEntries(reads.map((p) => [p, 'x'])))), []);
  const runs = ['a.py', 'b.sh', 'c', 'd.MJS', 'e.command', 'scripts/f.md', 'scripts/g.png', 'h.html'];
  assert.deepEqual(scriptsIn(files(Object.fromEntries(runs.map((p) => [p, 'x'])))), [...runs].sort());
  assert.deepEqual(scriptsIn(files({ 'notes.md': '#!/bin/sh\nls\n' })), ['notes.md']);

  const one = digestOf(files({ a: '1', b: '2' }));
  assert.equal(digestOf(files({ b: '2', a: '1' })), one);
  for (const other of [
    { a: '1' },
    { a: '1', b: '3' },
    { a: '1', c: '2' },
    { a: '2', b: '1' },
    { a: '1', b: '2', c: '' },
  ])
    assert.notEqual(digestOf(files(other)), one);
  assert.equal(lineFromName('pdf-form-filler'), 'Pdf form filler');
});

const SHIPPED = join(import.meta.dirname, '../../../recipes/skills');
const names = readdirSync(SHIPPED).sort();

test('builtin-text: twenty-nine skills that parse, fit their limits, and hold no account and no script', () => {
  assert.deepEqual(names, [
    ...['adding-a-connector', 'automation-authoring', 'checked-research', 'compare-and-buy'],
    ...['contract-duties', 'data-sellers', 'decision-help', 'designing-a-bot'],
    ...['follow-up', 'inbox-clean-up', 'learn-a-subject', 'learn-from-a-page'],
    ...['learn-loop'],
    ...['long-running-tasks', 'meeting-preparation', 'morning-card', 'notes-to-actions'],
    ...['page-wont-open', 'receipts-into-a-list', 'show-it-well', 'sign-in-and-secrets'],
    ...['skill-authoring', 'subscriptions-and-prices', 'sum-up', 'trip-planning'],
    ...['use-and-health', 'watch-a-subject', 'week-review', 'writing-for-the-owner'],
  ]);
  let lines = '';
  for (const name of names) {
    assert.deepEqual(readdirSync(join(SHIPPED, name)), ['SKILL.md'], name);
    const text = readFileSync(join(SHIPPED, name, 'SKILL.md'), 'utf8');
    const { body } = readSkill(text, name);
    const { description, metadata = {}, ...more } = frontOf(text);
    // That of the weekly look back is loaded by its own runs alone, so nobody has to find it.
    const isLoop = name === 'learn-loop';
    assert.deepEqual(more, isLoop ? { name, 'disable-model-invocation': true } : { name });
    const keys = isLoop ? [] : ['xinu-when', 'xinu-not-for'];
    assert.deepEqual(Object.keys(metadata as object), keys, name);
    if (!isLoop) lines += `${name}: ${String(description)}\n`;
    assert.ok(String(description).length <= 110, `${name}: ${String(description).length} characters`);
    assert.ok(textTokens(body) <= 1500, `${name}: ${textTokens(body)} tokens`);
    assert.doesNotMatch(text, /@|https?:|\/Users\/|~\//, name);
    for (const [host] of text.matchAll(/\b[\w-]+\.(?:com|net|org|io|example)\b/g))
      assert.match(host, /\.example$/);
    for (const [, other = ''] of text.matchAll(/the skill `([\w-]+)`/g))
      assert.ok(names.includes(other), other);
  }
  // Every request of every bot holds these lines, so more of them have to be shorter.
  assert.ok(textTokens(lines) <= 400, `${textTokens(lines)} tokens`);
});
