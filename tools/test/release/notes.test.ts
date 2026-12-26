import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { ROOT } from '../../src/lib.ts';
import {
  type Note,
  checkNotes,
  faultsOf,
  nameOf,
  readNote,
  safetyOf,
  wordsOf,
} from '../../src/release/notes.ts';
import { nextRelease, nextRepair } from '../../src/release/steps.ts';
import { scratchDir } from '../helpers.ts';

const owner = (text: string): Note => ({ for: 'owner', text });

test('release.notes: a note says for whom it is, and words that the owner knows', () => {
  assert.deepEqual(readNote('for: travel\nbranch: t3/x\n\nIt looks\nup trains.\n'), {
    ...{ for: 'travel', branch: 't3/x', text: 'It looks up trains.' },
  });
  for (const bad of [
    '',
    'It looks up trains.',
    'for: owner',
    'for: owner\nmore: x\n\nWords.',
    'for: a\nfor: b\n\nWords.',
    'for: owner\nsafety: no\n\nWords.',
    'for: none\nsafety: yes\n\nWords.',
  ])
    assert.equal(readNote(bad), null, bad);

  for (const fine of [
    'You can ask for a table of trips. It shows the price of each one.',
    'On your iPhone and on macOS the page opens faster.',
    'A well-known name is found, also at 9:30.',
  ])
    assert.deepEqual(faultsOf(owner(fine)), [], fine);
  const cases: [string, RegExp][] = [
    ['This is rule R-566.', /names a lane/],
    ['Built in L95a.', /names a lane/],
    ['See CHANGES 965.', /names a lane/],
    ['It is in notes.ts now.', /names a file/],
    ['It is in daemon/src now.', /names a file/],
    ['The value `on` is new.', /word of our code/],
    ['It calls makeTable for you.', /word of our code/],
    ['The table vault_kept is new.', /word of our code/],
    ['The Daemon is faster.', /word of our code/],
    ['It is new \u2014 and fast.', /has a dash/],
    ['It is new - and fast.', /has a dash/],
    ['One. Two. Three. Four.', /more than 3 sentences/],
    [`${'word '.repeat(20)}end.`, /more than 20 words/],
  ];
  for (const [text, why] of cases) assert.match(faultsOf(owner(text)).join('; '), why, text);
});

test('release.notes: the check names the file, and knows every bot and skill', (t) => {
  assert.deepEqual(checkNotes(ROOT), []);
  const root = scratchDir(t);
  const write = (path: string, text: string): void => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  write('recipes/bots/travel.xinu-recipe.json', '{"profile":{"name":"Trips"}}');
  write('recipes/skills/inbox-clean-up/SKILL.md', '');
  write('releases/next/a.md', 'for: travel\n\nIt looks up trains.');
  write('releases/next/b.md', 'for: skill/inbox-clean-up\n\nIt is faster.');
  write('releases/next/c.md', 'for: none\nbranch: t3/x\n\nOnly tests in tools/test.');
  assert.deepEqual(checkNotes(root), []);
  write('releases/next/d.txt', 'for: owner\n\nWords.');
  write('releases/next/e.md', 'for: skill/gone\n\nWords.');
  assert.deepEqual(
    checkNotes(root).map((f) => `${f.file} ${f.note ?? ''}`),
    [
      'releases/next/d.txt it is no note: see docs/MAINTAIN.md',
      'releases/next/e.md nobody is called skill/gone',
    ],
  );
  assert.equal(nameOf(root, 'travel'), 'Trips');
  assert.equal(nameOf(root, 'skill/inbox-clean-up'), 'The skill "inbox clean up"');
});

test('release.notes: whoever has skipped versions reads what came with each, as far as there is room', () => {
  const told = [
    { version: '0.9.0', notes: [owner('First.')] },
    { version: '0.10.0', notes: [{ for: 'travel', text: 'Trains.' }, owner('Second.')] },
  ];
  assert.equal(
    wordsOf(told, (who) => who.toUpperCase()),
    '- Second.\n- TRAVEL: Trains.\n\n**In 0.9.0**\n- First.',
  );
  const long = [{ version: '0.11.0', notes: [owner('x'.repeat(3990))] }, ...told];
  assert.equal(wordsOf(long, String), `- ${'x'.repeat(3990)}`);
  assert.equal(wordsOf([], String), '');
});

test('release.notes: the newest repair of a fault in safety is named, also for whoever has skipped it', () => {
  const repair = readNote('for: owner\nsafety: yes\n\nA link can no longer open a file.');
  assert.deepEqual(repair, { for: 'owner', safety: true, text: 'A link can no longer open a file.' });
  assert.ok(repair);
  const told = [
    { version: '0.11.0', notes: [owner('Third.')] },
    { version: '0.9.1', notes: [repair] },
    { version: '0.10.0', notes: [owner('Second.'), repair] },
  ];
  assert.equal(safetyOf(told), '0.10.0');
  assert.equal(safetyOf(told.slice(0, 1)), undefined);
});

test('release.version: a number is used once', () => {
  assert.equal(nextRelease([]), '0.1.0');
  assert.equal(nextRelease(['0.9.0', '0.10.3', '0.2.0']), '0.11.0');
  assert.equal(nextRepair('0.2.0', ['0.2.0', '0.3.0']), '0.2.1');
  assert.equal(nextRepair('0.2.0', ['0.2.0', '0.2.4', '0.3.9']), '0.2.5');
});
