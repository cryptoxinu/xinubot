import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { deriveBundle, writeKey } from '../../../daemon/src/backup/recovery-key.ts';
import { decrypted, exportLab, filesIn, newExportKey } from '../../../daemon/test/support/export-lab.ts';
import { killOnEnd } from '../../../daemon/test/support/on-end.ts';
import { until } from '../../../daemon/test/support/scripted-client.ts';
import { Xinu } from '../support/xinu.ts';

test('cli.export: opens an export with either key and no daemon, and a stop leaves nothing', async (t) => {
  const lab = await exportLab(t);
  await lab.say(lab.chat('work', 'Plans'), 'the words', { name: 'big.txt', data: randomBytes(900_000) });
  const [key, paper] = [await newExportKey(), randomBytes(32)];
  const { exportPub = '' } = await deriveBundle(paper);
  const file = join(lab.outside, 'one.tar.age');
  await lab.make('work', { to: file, recipients: [key.recipient, exportPub] });
  const xinu = new Xinu(t);
  const there = readdirSync(lab.outside);

  for (const [name, typed] of [
    ['one', key.text],
    ['two', writeKey(paper).toLowerCase().replaceAll('-', ' ')],
  ] as const) {
    const folder = join(lab.outside, name);
    const opened = await xinu.run(['export', 'open', file, folder, '--json'], `${typed}\n`);
    assert.equal(opened.exit, 0, opened.err + opened.out);
    const files = filesIn(folder);
    assert.deepEqual([opened.json[0]?.['files'], opened.json[0]?.['space']], [files.size, 'work']);
    assert.ok(files.has('Start Here.html'));
    // And the plain library opens it with what we print for it.
    const printed = await xinu.run(['export', 'key'], typed);
    assert.match(printed.out, /^AGE-SECRET-KEY-1[0-9A-Z]{58}\n$/);
    assert.ok((await decrypted(file, printed.out.trim())).length > 900_000);
    rmSync(folder, { recursive: true });
  }

  const to = join(lab.outside, 'new');
  const other = (await newExportKey()).text;
  const wrong: [string, RegExp][] = [
    [other, /This key belongs to another export/],
    [writeKey(randomBytes(32)), /made with an earlier recovery key/],
    [`${key.text.slice(0, -1)}${key.text.endsWith('A') ? 'B' : 'A'}`, /a character is wrong/],
  ];
  for (const [typed, words] of wrong) {
    const refused = await xinu.run(['export', 'open', file, to], typed);
    assert.equal(refused.exit, 1);
    assert.match(refused.err, words);
    assert.ok(!(refused.err + refused.out).includes(typed.slice(0, 9)));
  }
  assert.equal((await xinu.run(['export', 'open', file], key.text)).exit, 2);
  assert.equal((await xinu.run(['export', 'key', key.text])).exit, 2);
  assert.deepEqual(readdirSync(lab.outside), there);

  // What a killed one left goes with the next, and what one that still runs has does not.
  const [left, running] = [2 ** 30, process.pid].map((pid) =>
    join(lab.outside, `.xinu-opening-${pid}-0123456789ab`),
  );
  for (const folder of [left, running]) {
    mkdirSync(folder ?? '');
    writeFileSync(join(folder ?? '', 'plain.txt'), 'plain');
  }
  const good = await xinu.run(['export', 'open', file, to], key.text);
  assert.equal(good.exit, 0, good.err);
  assert.deepEqual([existsSync(left ?? ''), existsSync(running ?? '')], [false, true]);
});

const MAIN = join(import.meta.dirname, '../../src/main.ts');
/** The program at a terminal of its own. What it is given is typed once it has asked for the key. */
async function atTerminal(t: TestContext, command: string[], typed: string) {
  const words = [process.execPath, MAIN, ...command].map((w) => `'${w}'`).join(' ');
  const line = `${words}; echo "ended $?"`;
  const args =
    process.platform === 'darwin' ? ['-q', '/dev/null', 'sh', '-c', line] : ['-qec', line, '/dev/null'];
  const terminal = spawn('script', args, { stdio: ['pipe', 'pipe', 'inherit'] });
  killOnEnd(t, terminal);
  let seen = '';
  terminal.stdout.on('data', (part: Buffer) => (seen += part.toString()));
  const ended = once(terminal, 'close').then(() => seen);
  await until(() => seen.includes('not shown): '), 'the question');
  terminal.stdin.write(typed);
  return { ended, type: (more: string) => void terminal.stdin.write(more) };
}

test('cli.export: a terminal does not show the key', async (t) => {
  const { text } = await newExportKey();
  const good = await (await atTerminal(t, ['export', 'key'], `x\u007f${text}\r`)).ended;
  assert.match(good, /AGE-SECRET-KEY-1[0-9A-Z]{58}\s+ended 0/);
  assert.ok(!good.includes(text.slice(0, 9)));
  const stopped = await (await atTerminal(t, ['export', 'key'], `${text}\u0003`)).ended;
  assert.match(stopped, /ended 1/);
  assert.ok(!stopped.includes(text.slice(0, 9)) && !stopped.includes('AGE-SECRET-KEY'));
});

test('cli.export: Ctrl-C while it opens leaves nothing of it', async (t) => {
  const lab = await exportLab(t);
  const chat = lab.chat('work', 'Plans');
  for (let n = 0; n < 60; n++) await lab.say(chat, `${n}`, { name: `${n}.txt`, data: randomBytes(990_000) });
  const key = await newExportKey();
  const file = join(lab.outside, 'one.tar.age');
  await lab.make('work', { to: file, recipients: [key.recipient] });
  const there = readdirSync(lab.outside);
  const opening = await atTerminal(t, ['export', 'open', file, join(lab.outside, 'new')], `${key.text}\r`);
  await until(() => readdirSync(lab.outside).length > there.length, 'the first file');
  opening.type('\u0003');
  const seen = await opening.ended;
  assert.deepEqual(readdirSync(lab.outside), there);
  assert.match(seen, /It was stopped, and nothing is left of it/);
});
