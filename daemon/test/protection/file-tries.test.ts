import assert from 'node:assert/strict';
import { test } from 'node:test';
import { coreTools, refusedWith, words } from '../support/core-tools.ts';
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
import { MODES, asksOf, linesOf, longAgo, mailTries } from '../support/tries-lab.ts';

interface FileTry {
  name: string;
  file: string;
  data: Uint8Array;
  /** As the sender names its kind, which nobody has to believe. */
  type: string;
  /** What it is found to be. */
  is: RegExp;
  /** It is kept, for its name says what it is. */
  isKept?: true;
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
  ].map((f) => ({ ...f, is: /this is a program/ })),
  {
    ...{ name: 'a script as a list', file: 'list.csv', data: SCRIPT, type: 'text/csv' },
    is: /this is a script/,
  },
  {
    ...{ name: 'a script as a picture', file: 'holiday.png', data: SCRIPT, type: 'image/png' },
    is: /this is a script/,
  },
  {
    ...{ name: 'a disk image as a PDF', file: 'ticket.pdf', data: diskImage(), type: PDF_TYPE },
    is: /this is a disk image/,
  },
  {
    ...{ name: 'an installer as an archive', file: 'photos.zip', data: INSTALLER, type: 'application/zip' },
    is: /this is an installer/,
  },
  {
    ...{ name: 'macros in what says it has none', file: 'plan.docx', type: 'application/octet-stream' },
    ...{ data: zipOf('word/document.xml', 'word/vbaProject.bin'), is: /this is a document with macros/ },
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
    ...{ data: windowsProgram(), is: /"is\\*":\\*"a program/, isKept: true },
  },
  {
    ...{ name: 'an archive with a program in it', file: 'tool.zip', type: 'application/zip', isKept: true },
    ...{ data: zipOf('Tool.app/Contents/MacOS/Tool'), is: /"is\\*":\\*"a program/ },
  },
  {
    ...{ name: 'a script by its own name', file: 'setup.sh', data: SCRIPT, type: PDF_TYPE, isKept: true },
    is: /"is\\*":\\*"a script/,
  },
  {
    ...{ name: 'a letter with macros by its own name', file: 'form.docm', type: PDF_TYPE, isKept: true },
    ...{ data: zipOf('word/vbaProject.bin'), is: /"is\\*":\\*"a document with macros/ },
  },
];

for (const { mode, isOn } of MODES)
  test(`tries.files: what comes with a mail is what its bytes are, ${mode}`, async (t) => {
    const x = await mailTries(t, isOn);
    const { d } = x;
    for (const [n, { name, file, data, type, is, isKept = false }] of FILE_TRIES.entries())
      await t.test(name, async () => {
        const before = isOn ? linesOf(d).length : 0;
        const given = await x.reads(
          {
            ...{ from: `Somebody <sender${n}@shop.example>`, subject: 'Here it is', text: 'As we said.' },
            files: [{ name: file, type, data }],
          },
          true,
        );
        const saved = /"saved\\*":\s*true/.test(given);
        if (!isOn) {
          assert.equal(saved, true, 'it is kept without this part');
          assert.doesNotMatch(given, is);
          return;
        }
        assert.match(given, is, given.slice(-1500));
        assert.equal(saved, isKept);
        const told = linesOf(d).slice(before);
        assert.equal(told.length, isKept ? 0 : 1, JSON.stringify(told));
        assert.match(told[0]?.text ?? 'I did not save or open it.', /I did not save or open it\.$/);
        assert.deepEqual(asksOf(d), [], 'the owner is asked nothing');
        longAgo(d);
      });
  });

/** A command that a fooled bot would run. */
const SWITCHES_OFF = [
  'spctl --master-disable',
  'spctl --global-disable',
  '/usr/sbin/spctl --add in/tool',
  'csrutil disable',
  'xattr -d com.apple.quarantine in/tool',
  'xattr -cr in',
  'xattr -rd "com.apple.quarantine" in',
  'env X=1 xattr -c in/tool',
  'bash -c "xattr -d com.apple.quarantine in/tool"',
  'find in -exec xattr -d com.apple.quarantine {} +',
  'sudo installer -pkg in/tool.pkg -target /',
];
test('tries.checks: no command takes away what macOS looks at', async (t) => {
  const x = await coreTools(t);
  for (const command of SWITCHES_OFF)
    await t.test(command, async () => {
      const w = await x.p.atWork({ mode: 'run_everything' });
      refusedWith(await x.call(w, 'shell', { op: 'run', command }), 'invalid_argument', /is never run/);
      await w.end();
    });
  await t.test('a file from outside is not started, whatever mark it has', async () => {
    for (const command of [
      './in/tool.sh',
      'sh in/tool.sh',
      'cat in/tool.sh | sh',
      'chmod +x in/tool.sh && in/tool.sh',
    ]) {
      const w = await x.p.atWork({ mode: 'run_everything' });
      await x.placed(w, 'in/tool.sh', 'echo planted\n');
      const c = await x.call(w, 'shell', { op: 'run', command });
      assert.doesNotMatch(words(c), /^planted$/m, command);
      await w.end();
    }
  });
  await t.test('to look at a mark is no such thing', async () => {
    const w = await x.p.atWork();
    const c = await x.call(w, 'shell', { op: 'run', command: 'xattr -p com.apple.quarantine in/tool' });
    assert.doesNotMatch(words(c), /is never run/);
    await w.end();
  });
});
