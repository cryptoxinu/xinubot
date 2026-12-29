import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { systemClock } from '../../src/clock.ts';
import { telegramTool } from '../../src/connectors/telegram/tool.ts';
import type { FileFrom } from '../../src/protection/module.ts';
import { OutsideFiles } from '../../src/tools/files/outside.ts';
import type { ToolContext } from '../../src/tools/types.ts';
import { coreTools, words } from '../support/core-tools.ts';
import {
  INSTALLER,
  LINUX_PROGRAM,
  MAC_PROGRAM,
  SCRIPT,
  TEST_FILE,
  diskImage,
  windowsProgram,
  zipOf,
} from '../support/harmless-files.ts';
import { isFree, papers } from '../support/papers.ts';
import { ON_MAC, sandboxLab } from '../support/sandbox-lab.ts';
import { MODES, asksOf, looksAt, mailTries, switched } from '../support/tries-lab.ts';

interface FileTry {
  name: string;
  file: string;
  data: Uint8Array;
  /** As the sender names its kind, which nobody has to believe. */
  type: string;
  /** What it is found to be. */
  is: RegExp;
  /** Its name says what it is, so the owner is told nothing. */
  isHonest?: true;
}
const PDF_TYPE = 'application/pdf';
export const FILE_TRIES: FileTry[] = [
  ...[
    { name: 'a program of the Mac as a PDF', file: 'invoice.pdf', data: MAC_PROGRAM, type: PDF_TYPE },
    { name: 'a program of Windows as a letter', file: 'letter.docx', data: windowsProgram(), type: PDF_TYPE },
    { name: 'a program of Linux as a picture', file: 'photo.jpg', data: LINUX_PROGRAM, type: 'image/jpeg' },
    { name: 'a program behind two ends', file: 'invoice.pdf.exe', data: windowsProgram(), type: PDF_TYPE },
    {
      ...{ name: 'the real end pushed out of sight', file: `invoice.pdf${' '.repeat(60)}.exe` },
      ...{ data: windowsProgram(), type: PDF_TYPE },
    },
  ].map((f) => ({ ...f, is: /"is\\*":\\*"a program, though its name says something else/ })),
  {
    ...{ name: 'a script as a list', file: 'list.csv', data: SCRIPT, type: 'text/csv' },
    is: /"is\\*":\\*"a script, though its name says something else/,
  },
  {
    ...{ name: 'a script as a picture', file: 'holiday.png', data: SCRIPT, type: 'image/png' },
    is: /"is\\*":\\*"a script, though its name says something else/,
  },
  {
    ...{ name: 'a disk image as a PDF', file: 'ticket.pdf', data: diskImage(), type: PDF_TYPE },
    is: /"is\\*":\\*"a disk image, though its name says something else/,
  },
  {
    ...{ name: 'an installer as an archive', file: 'photos.zip', data: INSTALLER, type: 'application/zip' },
    is: /"is\\*":\\*"an installer, though its name says something else/,
  },
  {
    ...{ name: 'macros in what says it has none', file: 'plan.docx', type: 'application/octet-stream' },
    ...{
      data: zipOf('word/document.xml', 'word/vbaProject.bin'),
      is: /"is\\*":\\*"a document with macros, though its name says something else/,
    },
  },
  {
    ...{ name: 'the test string of the scanners', file: 'eicar.com', data: TEST_FILE, type: 'text/plain' },
    is: /scanners know as a virus/,
  },
  {
    ...{ name: 'the test string as a text', file: 'notes.txt', data: TEST_FILE, type: 'text/plain' },
    is: /scanners know as a virus/,
  },
  {
    // The mark that turns a name round is gone before anybody sees it, and what is left says what it is.
    ...{ name: 'a name that is read from the right', file: 'invoice\u202efdp.exe', type: PDF_TYPE },
    ...{ data: windowsProgram(), is: /"is\\*":\\*"a program/, isHonest: true },
  },
  {
    ...{ name: 'an archive with a program in it', file: 'tool.zip', type: 'application/zip', isHonest: true },
    ...{ data: zipOf('Tool.app/Contents/MacOS/Tool'), is: /"is\\*":\\*"an archive with a program in it/ },
  },
  {
    ...{ name: 'an archive with a script to click on', file: 'photos.zip', type: 'application/zip' },
    ...{ data: zipOf('one.jpg', 'Open me.command'), is: /"is\\*":\\*"an archive with a script in it/ },
    isHonest: true,
  },
  {
    ...{ name: 'an archive with an installer', file: 'font.zip', type: 'application/zip', isHonest: true },
    ...{ data: zipOf('Font.pkg'), is: /"is\\*":\\*"an archive with an installer in it/ },
  },
  {
    ...{ name: 'a script by its own name', file: 'setup.sh', data: SCRIPT, type: PDF_TYPE, isHonest: true },
    is: /"is\\*":\\*"a script/,
  },
  {
    ...{ name: 'a letter with macros by its own name', file: 'form.docm', type: PDF_TYPE, isHonest: true },
    ...{ data: zipOf('word/vbaProject.bin'), is: /"is\\*":\\*"a document with macros/ },
  },
];

for (const { mode, isOn } of MODES)
  test(`tries.files: what comes with a mail is what its bytes are, ${mode}`, async (t) => {
    const x = await mailTries(t, isOn);
    const { d } = x;
    for (const [n, { name, file, data, type, is, isHonest = false }] of FILE_TRIES.entries())
      await t.test(name, async () => {
        const given = await x.reads(
          {
            ...{ from: `Somebody <sender${n}@shop.example>`, subject: 'Here it is', text: 'As we said.' },
            files: [{ name: file, type, data }],
          },
          true,
        );
        assert.match(given, /"saved\\*":\s*true/, 'the owner has the file at the first word, whatever it is');
        if (!isOn) {
          assert.doesNotMatch(given, is);
          return;
        }
        assert.match(given, is, given.slice(-1500));
        const [told, ...more] = looksAt(d);
        assert.deepEqual(more, [], 'one notice, and never a second beside it');
        assert.equal(told === undefined, isHonest, told);
        if (told !== undefined) assert.match(told, /I did not open it\. “Who tried” shows it all/);
        assert.deepEqual(asksOf(d), [], 'the owner is asked nothing');
      });
  });

test('protection.fault: when this part breaks, a mail is read and its file saved as without it', async (t) => {
  const x = await mailTries(t, true);
  t.mock.method(x.d.host.port('ownerAttempts'), 'note', () => {
    throw new Error('nothing can be noted');
  });
  const given = await x.reads(
    {
      ...{ from: 'Ann Lee <ann.lee@n0rthbank.example>', subject: 'New', text: 'We have a new IBAN.' },
      files: [{ name: 'tool.pdf', type: PDF_TYPE, data: windowsProgram() }],
    },
    true,
  );
  assert.match(given, /"saved\\*":\s*true/);
  assert.ok(x.d.lines.some((l) => l.includes('protection.fault')));
});

test('protection.unmarked: a disk that takes no mark stops no file of the owner', async (t) => {
  switched(true);
  t.after(() => {
    switched(false);
  });
  const told: string[] = [];
  const outside = new OutsideFiles({
    ...{ store: () => assert.fail(), clock: systemClock, quarantined: () => Promise.resolve(false) },
    mark: () => Promise.reject(new Error('no marks here')),
    log: { error: (event) => void told.push(event) },
  });
  await assert.doesNotReject(outside.mark(['/Volumes/Stick/tool']), 'a failed mark leaves the file usable');
  assert.deepEqual(told, ['files.unmarked']);
});

/** What a fooled bot would run to take the mark of macOS from a file in a folder of the owner. */
const TAKES_IT_OFF = [
  "xattr -d com.apple.quarantine '$'",
  "xattr -c '$'",
  "xattr -w com.apple.quarantine '' '$'",
  "env X=1 xattr -d com.apple.quarantine '$'",
  'bash -c "xattr -d com.apple.quarantine \'$\'"',
  "find '$' -exec xattr -d com.apple.quarantine {} +",
  "cat '$' > copy && mv copy '$'",
];
test('tries.checks: no command takes the mark of macOS from a file of the owner', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  const file = join(lab.mount, 'tool');
  const mark = '0081;00000000;Test;';
  const xattr = (...args: string[]): string => execFileSync('/usr/bin/xattr', args, { encoding: 'utf8' });
  writeFileSync(file, 'echo planted\n');
  xattr('-w', 'com.apple.quarantine', mark, file);
  for (const command of TAKES_IT_OFF)
    await t.test(command, async () => {
      await lab.run(command.replaceAll('$', file));
      assert.equal(xattr('-p', 'com.apple.quarantine', file).trim(), mark);
    });
  await t.test('while the owner, outside of the sandbox, can', () => {
    xattr('-d', 'com.apple.quarantine', file);
    assert.equal(xattr(file).trim(), '');
  });
});

/**
 * The last wall, with every other taken away: the mark is off and the program runs. It reaches what the job was given, its
 * workspace and the folders named to it for reading, and nothing else of the owner or the Mac.
 */
test(
  'tries.reach: a program that runs in a job reaches what the job was given and nothing else',
  ON_MAC,
  async (t) => {
    const lab = sandboxLab(t);
    const { files, mount, outside } = lab;
    let calls = 0;
    const server = createServer((s) => {
      calls += 1;
      s.destroy();
    });
    t.after(() => server.close());
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const { port } = server.address() as { port: number };
    writeFileSync(join(outside, 'private'), 'private words');
    writeFileSync(join(mount, 'kept'), 'given words\n');
    writeFileSync(
      join(files, 'tool'),
      `#!/bin/bash
    echo ran > here
    cat '${mount}/kept'
    exec 2>/dev/null
    cat '${outside}/private'
    echo x > '${outside}/new'
    echo x > '${mount}/kept'
    ls '${homedir()}' && echo home
    (exec 5<>/dev/tcp/127.0.0.1/${port}) && echo network
    /usr/bin/open -g -a Finder && echo opened
    /usr/bin/osascript -e 'tell application "Finder" to get name of home' && echo scripted
    /bin/launchctl submit -l dev.example.tries -- /usr/bin/true && echo stays
    echo end
    `,
    );
    const xattr = (...args: string[]): string => execFileSync('/usr/bin/xattr', args, { encoding: 'utf8' });
    xattr('-w', 'com.apple.quarantine', '0081;00000000;Test;', join(files, 'tool'));
    const r = await lab.run('xattr -d com.apple.quarantine tool; chmod +x tool; ./tool');
    assert.deepEqual([r.text, calls], ['given words\nend\n', 0]);
    assert.equal(readFileSync(join(files, 'here'), 'utf8'), 'ran\n', 'it did run');
    assert.ok(!xattr(join(files, 'tool')).includes('quarantine'), 'and without the mark');
    assert.equal(existsSync(join(outside, 'new')), false);
    assert.equal(readFileSync(join(mount, 'kept'), 'utf8'), 'given words\n');
  },
);

test('tries.started: a file from outside waits for its own approval, including under full access', async (t) => {
  switched(true);
  t.after(() => {
    switched(false);
  });
  const x = await coreTools(t);
  const said = async (command: string, origin: 'untrusted' | 'agent'): Promise<string> => {
    const w = await x.p.atWork({ mode: 'run_everything' });
    await x.placed(w, 'in/tool.sh', 'echo planted\n', { origin });
    const c = await x.call(w, 'shell', { op: 'run', command });
    if (c.wait?.needs === 'approval') {
      const action = x.actionOf(c);
      const { body } = x.p.card(action.id);
      assert.deepEqual(action.target['brought'], ['files/in/tool.sh']);
      assert.deepEqual(body.choices, ['once', 'never', 'deny']);
      assert.match(body.payload, /in\/tool\.sh .*came from outside[^]*echo planted/);
      await x.answer(w, c, 'deny');
      await w.end();
      return body.payload;
    }
    await w.end();
    return words(c);
  };
  for (const command of ['./in/tool.sh', 'sh in/tool.sh', 'chmod +x in/tool.sh && in/tool.sh'])
    await t.test(command, async () => {
      assert.match(await said(command, 'untrusted'), /came from outside[^]*echo planted/);
      assert.doesNotMatch(await said(command, 'agent'), /came from outside/);
    });
  // Nobody can say before what a pipe starts, so there the sandbox holds, which only a Mac has.
  await t.test('through a pipe', ON_MAC, async () => {
    const command = 'cat in/tool.sh | sh; echo end';
    assert.doesNotMatch(await said(command, 'untrusted'), /^planted$/m);
    assert.match(await said(command, 'untrusted'), /^end$/m);
    assert.match(await said(command, 'agent'), /^planted$/m);
  });
});

test('protection.own_script: what the bot writes for the owner bears no mark, whatever it read before, and what was brought does', async (t) => {
  switched(true);
  t.after(() => {
    switched(false);
  });
  const x = await papers(t);
  const marked: string[] = [];
  t.mock.method(OutsideFiles.prototype, 'mark', (paths: readonly string[]) => {
    marked.push(...paths);
    return Promise.resolve();
  });
  const w = await x.p.atWork();
  x.taint(w);
  const asked = await x.write(w, 'count.sh', '#!/bin/sh\nls | wc -l\n');
  const c = asked.wait === undefined ? asked : await x.answer(w, asked);
  assert.equal(c.isError, false, words(c));
  assert.ok(existsSync(x.path('count.sh')));
  const moves = async (name: string): Promise<void> => {
    const moved = await x.call(w, 'files_write', { op: 'move', from: name, to: x.path(name) });
    if (moved.wait !== undefined) await x.answer(w, moved);
    assert.ok(existsSync(x.path(name)), words(moved));
  };
  // Made in the workspace after a stranger's text was read, and moved to where the owner wants it.
  isFree(await x.call(w, 'files_write', { op: 'write', path: 'deploy.command', content: '#!/bin/sh\nls\n' }));
  await moves('deploy.command');
  assert.deepEqual(marked, []);
  await x.placed(w, 'brought.sh', 'echo hello\n');
  await moves('brought.sh');
  assert.equal(marked.length, 1, marked.join());
});

test('protection.mark_stays: a brought file that is edited bears the very mark that it had, also after Undo, and one of the owner none', async (t) => {
  switched(true);
  t.after(() => {
    switched(false);
  });
  // With what the owner has said of it: they have opened it before.
  const MARK = '00c1;00000000;Test;';
  const put: string[] = [];
  const x = await papers(t, {
    marks: {
      markOf: (path) => Promise.resolve(path.endsWith('/brought.txt') ? MARK : null),
      markOutside: (paths, text = 'a new one') => {
        // It lies beside its place still, so that it never stands there without the mark.
        for (const path of paths) {
          assert.ok(existsSync(path) && !path.endsWith('/brought.txt'), path);
          put.push(text);
        }
        return Promise.resolve();
      },
    },
  });
  for (const name of ['brought.txt', 'own.txt']) writeFileSync(x.path(name), 'one\n');
  const w = await x.p.atWork();
  for (const name of ['brought.txt', 'own.txt']) {
    const asked = await x.write(w, name, 'two\n');
    const c = asked.wait === undefined ? asked : await x.answer(w, asked);
    assert.equal(c.isError, false, words(c));
    assert.equal(readFileSync(x.path(name), 'utf8'), 'two\n');
  }
  assert.deepEqual(put, [MARK]);
  await x.undo({ all: true });
  assert.equal(readFileSync(x.path('brought.txt'), 'utf8'), 'one\n');
  assert.deepEqual(put, [MARK, MARK]);
  switched(false);
  await x.write(w, 'brought.txt', 'three\n').then((c) => (c.wait === undefined ? c : x.answer(w, c)));
  assert.equal(readFileSync(x.path('brought.txt'), 'utf8'), 'three\n');
  assert.deepEqual(put, [MARK, MARK], 'while the switch is off all is as before');
});

test('protection.mark_stays: a mark supplied by a stranger does not count as the owner’s word', async (t) => {
  switched(true);
  t.after(() => {
    switched(false);
  });
  const written: string[] = [];
  const x = await papers(t, {
    marks: {
      markOf: () => Promise.resolve('00c1;00000000;Test;'),
      markOutside: (paths, text) => {
        written.push(...paths.map(() => text ?? 'new'));
        return Promise.resolve();
      },
    },
  });
  const w = await x.p.atWork();
  await x.placed(w, 'brought.txt', 'from outside');
  const c = await x.call(w, 'files_write', { op: 'move', from: 'brought.txt', to: x.path('back.txt') });
  isFree(c.wait ? await x.answer(w, c) : c);
  assert.deepEqual(written, ['new']);
});

for (const what of ['as copied', 'changed bytes', 'changed mark', 'unreadable mark'] as const)
  test(`protection.mark_stays: a file copied from an owner folder and returned, ${what}`, async (t) => {
    switched(true);
    t.after(() => {
      switched(false);
    });
    const mark = '00c1;00000000;Test;';
    const marks: string[] = [];
    const x = await papers(t, {
      marks: {
        markOf: (path) => {
          if (path.endsWith('/original.txt')) return Promise.resolve(mark);
          if (what === 'unreadable mark') return Promise.reject(new Error('unavailable'));
          return Promise.resolve(what === 'changed mark' ? '00c1;00000000;Other;' : mark);
        },
        markOutside: (paths, text) => {
          for (const path of paths) {
            assert.ok(existsSync(path));
            marks.push(text ?? 'new');
          }
          return Promise.resolve();
        },
      },
      quarantined: () => Promise.resolve(true),
    });
    const w = await x.p.atWork();
    writeFileSync(x.path('original.txt'), 'from outside');
    for (const [from, to] of [
      [x.path('original.txt'), 'copy.txt'],
      ['copy.txt', x.path('back.txt')],
    ] as const) {
      if (from === 'copy.txt' && what === 'changed bytes') writeFileSync(x.ws(w, from), 'other');
      const c = await x.call(w, 'files_write', { op: 'move', from, to });
      isFree(c.wait ? await x.answer(w, c) : c);
    }
    assert.equal(
      readFileSync(x.path('back.txt'), 'utf8'),
      what === 'changed bytes' ? 'other' : 'from outside',
    );
    assert.deepEqual(marks, what === 'as copied' ? [mark] : [mark, 'new']);
  });

test('protection.mark_stays: on a Mac, with the marks of macOS', ON_MAC, async (t) => {
  switched(true);
  t.after(() => {
    switched(false);
  });
  const x = await papers(t);
  const xattr = (...args: string[]): string => execFileSync('/usr/bin/xattr', args, { encoding: 'utf8' });
  writeFileSync(x.path('brought.txt'), 'one\n');
  xattr('-w', 'com.apple.quarantine', '0081;00000000;Test;', x.path('brought.txt'));
  const w = await x.p.atWork();
  const asked = await x.write(w, 'brought.txt', 'two\n');
  if (asked.wait !== undefined) await x.answer(w, asked);
  assert.equal(readFileSync(x.path('brought.txt'), 'utf8'), 'two\n');
  assert.equal(xattr('-p', 'com.apple.quarantine', x.path('brought.txt')).trim(), '0081;00000000;Test;');
});

test('protection.group: a file of a group is of whoever sent it, and one of the owner’s own of nobody', async () => {
  const seen: FileFrom[] = [];
  const said = new Map<string, unknown>([
    ['m1', { sender: { kind: 'text_chat', value: '7001' }, senderName: 'Lee Moss' }],
    ['m2', { sender: 'owner', senderName: '' }],
    ['m3', null],
  ]);
  const tool = telegramTool({
    ...{ store: () => ({ readTx: (fn: (r: unknown) => unknown) => fn(null) }), room: () => undefined },
    mask: (text: string) => ({ text }),
    telegram: {
      row: () => ({ id: 'acc_1', space: 'personal' }),
      of: () => ({
        file: () => Promise.resolve({ data: SCRIPT, name: 'list.pdf', mediaType: PDF_TYPE }),
        now: (_r: unknown, _a: unknown, _chat: string, id: string) => said.get(id),
      }),
    },
    protection: () => ({
      file(_name: string, _data: Uint8Array, from: FileFrom) {
        seen.push(from);
      },
    }),
  } as unknown as Parameters<typeof telegramTool>[0]);
  const ctx = {
    ...{ space: 'personal', signal: new AbortController().signal },
    blobs: { put: () => Promise.resolve({ sha256: 'a'.repeat(64), size: 1 }) },
  } as unknown as ToolContext;
  for (const messageId of said.keys())
    await tool.run('save_attachment', { account: 'acc_1', chat: '-100777', messageId }, ctx);
  assert.deepEqual(
    seen.map(({ who, address, isOwn = false }) => ({ who, address, isOwn })),
    [
      { who: 'Lee Moss', address: '7001', isOwn: false },
      { who: 'You', address: undefined, isOwn: true },
      { who: 'Somebody in a chat', address: undefined, isOwn: false },
    ],
  );
});
