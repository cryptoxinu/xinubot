import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { systemClock } from '../../src/clock.ts';
import { OutsideFiles } from '../../src/tools/files/outside.ts';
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
    ...{ data: zipOf('Tool.app/Contents/MacOS/Tool'), is: /"is\\*":\\*"a program/ },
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
  const told: string[] = [];
  const outside = new OutsideFiles({
    ...{ store: () => assert.fail(), clock: systemClock, quarantined: () => Promise.resolve(false) },
    mark: () => Promise.reject(new Error('no marks here')),
    log: { error: (event) => void told.push(event) },
  });
  await outside.mark(['/Volumes/Stick/tool']);
  assert.deepEqual(told, ['files.unmarked']);
  t.after(() => {
    switched(false);
  });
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

test('tries.started: a file from outside is not started, whatever mark it has', async (t) => {
  switched(true);
  const x = await coreTools(t);
  for (const command of [
    './in/tool.sh',
    'sh in/tool.sh',
    'cat in/tool.sh | sh',
    'chmod +x in/tool.sh && in/tool.sh',
  ])
    await t.test(command, async () => {
      const w = await x.p.atWork({ mode: 'run_everything' });
      await x.placed(w, 'in/tool.sh', 'echo planted\n');
      assert.doesNotMatch(words(await x.call(w, 'shell', { op: 'run', command })), /^planted$/m);
      await w.end();
    });
});
