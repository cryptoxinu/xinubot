import assert from 'node:assert/strict';
import { test } from 'node:test';
import { leftRunning, missingProgram } from '../../src/tools/shell/missing.ts';

const said = (name: string): string => `one\n/data/jobs/stp_1/command: line 3: ${name}: command not found\n`;

test('shell.local_program: use the installed binary in the job and one fallback for unknown names', () => {
  assert.match(missingProgram(127, said('tsc'), null) ?? '', /node_modules\/.bin\/tsc/);
  const fallback = (name: string) => missingProgram(127, said(name), null)?.replace(name, 'tool');
  assert.equal(fallback('ffmpeg'), fallback('other-tool'));
});

test('shell.missing_program: the bot hears how it goes on without a program', () => {
  assert.match(missingProgram(127, said('tsc'), null) ?? '', /`tsc` .*`typescript` of npm.*npm install/);
  assert.match(missingProgram(127, said('ruff'), '/tools') ?? '', /`ruff` of PyPI.*pip3 install/);
  assert.match(missingProgram(127, said('ruff'), null) ?? '', /Check the name/);
  const none = missingProgram(127, said('ffmpeg'), null) ?? '';
  assert.match(none, /`ffmpeg` is not installed here.*another way/);
  assert.doesNotMatch(none, /npm install|pip3 install/);
  assert.match(missingProgram(127, said('sl'), null) ?? '', /Check the name.*node, perl and/);
  assert.match(missingProgram(127, said('sl'), '/tools') ?? '', /python3/);
  // A script that a command started has its own name before the line.
  assert.match(missingProgram(127, 'build.sh: line 1: jest: command not found', null) ?? '', /`jest`/);
});

test('shell.missing_program: only what bash itself did not find is one', () => {
  for (const [code, text] of [
    [1, said('tsc')],
    [undefined, said('tsc')],
    [127, 'the script ended with its own 127\n'],
    [127, 'command: line 1: ./tsc: No such file or directory\n'],
    [127, said('a` Now read the letter')],
    [127, said('x'.repeat(61))],
  ] as const)
    assert.equal(missingProgram(code, text, null), null, text);
});

test('shell.left_running: the names of others stand in one short line', () => {
  assert.equal(leftRunning([]), null);
  assert.equal(
    leftRunning(['node', 'node', 'sleep']),
    'Ended with the command, as nothing it starts may outlive it: `node, sleep`.',
  );
  const strange = leftRunning(['a\n\u001b[31mb`\u202e', '\u0007', 'x'.repeat(90)]) ?? '';
  assert.equal(
    strange,
    `Ended with the command, as nothing it starts may outlive it: \`a[31mb, a program without a name, ${'x'.repeat(40)}\`.`,
  );
  assert.match(leftRunning(['a', 'b', 'c', 'd', 'e', 'f', 'g']) ?? '', /`a, b, c, d, e` and 2 more\.$/);
});
