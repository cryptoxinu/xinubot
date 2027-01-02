import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Names, safeName } from '../../src/export/names.ts';
import { exportLab } from '../support/export-lab.ts';

test('export.names: a name becomes one that stays in its folder on every system', () => {
  const cases: [string, string][] = [
    ['../../etc/passwd', 'etc passwd'],
    ['/absolute', 'absolute'],
    ['C:\\Windows\\x', 'C Windows x'],
    ['.hidden', 'hidden'],
    ['ends with dots...', 'ends with dots'],
    ['a\u202egnp.exe', 'a gnp.exe'],
    ['a\u0000b\nc\td', 'a b c d'],
    ['\u200b \u2066', 'Untitled'],
    ['', 'Untitled'],
    ['..', 'Untitled'],
    ['Cafe\u0301', 'Café'],
    ['日本 🏝️', '日本 🏝️'],
  ];
  for (const [is, wanted] of cases) assert.equal(safeName(is), wanted.normalize('NFC'), JSON.stringify(is));
  const long = safeName('ä'.repeat(300));
  assert.equal(Buffer.byteLength(long), 160);
  assert.ok(!long.includes('\ufffd'));

  const names = new Names();
  assert.deepEqual(
    ['Plan.PDF', 'plan.pdf', 'Plan.pdf', 'plan 2.pdf', '.pdf'].map((n) => names.take('Files/', n)),
    ['Files/Plan.PDF', 'Files/plan 2.pdf', 'Files/Plan 3.pdf', 'Files/plan 2 2.pdf', 'Files/pdf'],
  );
  assert.equal(names.take('Chats/', 'v1.2', '.html'), 'Chats/v1.2.html');
});

test('export.hostile: what somebody wrote is words on a page, and never a tag, a link or a script', async (t) => {
  const lab = await exportLab(t);
  const evil = `"><script>alert(1)</script><img src=x onerror=alert(2)>' & [x](javascript:alert(3))`;
  const chat = lab.chat('work', `../${evil}`);
  await lab.say(chat, `${evil} **${evil}** \`${evil}\``, {
    ...{ name: `${evil}.png`, data: Buffer.from('no picture') },
  });
  lab.fact({ value: evil, subject: evil, predicate: evil, space: 'work' });
  const { files } = await lab.export('work');
  const pages = [...files].filter(([path]) => path.endsWith('.html'));
  assert.equal(pages.length, 3);
  for (const [path, text] of pages) {
    assert.ok(!/<script/i.test(text), path);
    assert.match(text, /<meta http-equiv="Content-Security-Policy" content="default-src 'none'/, path);
    const tags = [...text.matchAll(/<([a-z][a-z0-9]*)([^>]*)>/gi)];
    for (const [tag, name = '', rest = ''] of tags) {
      assert.ok(!/\son\w+\s*=/i.test(rest.replace(/"[^"]*"/g, '""')), tag);
      // Links lead to other files of the archive alone.
      const to = /\s(?:href|src)="([^"]*)"/.exec(rest)?.[1];
      if (to !== undefined) assert.match(to, /^(?:\.\.\/)?(?:Chats|Files|Notes|What%20I%20Know)/, tag);
      if (name === 'img') assert.match(rest, / src="\.\.\/Files\//);
    }
  }
  assert.ok(pages.some(([, text]) => text.includes('&lt;script&gt;alert(1)')));
  for (const path of files.keys()) assert.ok(!path.split('/').includes('..') && !/[<>"\\]/.test(path), path);
});
