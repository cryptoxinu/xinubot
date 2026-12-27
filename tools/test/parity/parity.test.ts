import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { ROOT } from '../../src/lib.ts';
import { runTool, scratchDir } from '../helpers.ts';

const BRIEF = 'docs/plan/lanes/L35-mac-app.md';
const EXCEPTIONS = 'apps/shared/parity-exceptions.json';
const VIEW = 'apps/shared/Packages/XinuCards/Sources/XinuCards/View.swift';
const COMPAT = 'apps/shared/Packages/XinuPlatform/Sources/Compat/Compat.swift';

function tree(t: TestContext, files: Record<string, string>): string {
  const dir = scratchDir(t);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  return dir;
}

test('parity.repo: both checks pass on this repository', () => {
  for (const script of ['check-seams.ts', 'check-parity.ts']) {
    const run = runTool(script);
    assert.equal(run.status, 0, run.output);
  }
});

test('parity.seams: a platform is named only in Compat and in tests', (t) => {
  const lines = [
    '#if os(macOS)',
    '#elseif canImport(UIKit)',
    'import AppKit',
    '  @preconcurrency import UIKit',
  ];
  for (const line of lines) {
    const run = runTool('check-seams.ts', [tree(t, { [VIEW]: `import SwiftUI\n${line}\n` })]);
    assert.equal(run.status, 1, line);
    assert.match(run.output, /platform .*View\.swift:2/);
    const allowed = tree(t, {
      [COMPAT]: `${line}\n`,
      'apps/shared/Packages/XinuSync/Tests/XinuSyncTests/ServerTests.swift': `${line}\n`,
      [VIEW]: `// ${line}\n#if DEBUG\n#endif\n`,
    });
    assert.equal(runTool('check-seams.ts', [allowed]).status, 0, line);
  }
});

test('parity.seams: what takes the pictures of the tests names a platform while it is in no release', (t) => {
  const picture = 'apps/shared/Packages/Look/Sources/Look/Testing/WindowPicture.swift';
  const inside = '  import AppKit\n  #if os(macOS)\n  #endif\n';
  const status = (file: string, text: string) =>
    runTool('check-seams.ts', [tree(t, { [file]: text })]).status;
  assert.equal(status(picture, `#if DEBUG && os(macOS)\n${inside}#endif\n`), 0);
  assert.equal(status(picture, inside), 1, 'it would ship');
  assert.equal(status(picture, `#if DEBUG || os(macOS)\n${inside}#endif\n`), 1, 'it ships on a Mac');
  assert.equal(status(picture, `#if DEBUG\n#endif\n${inside}`), 1, 'behind what is left out');
  assert.equal(status(picture, `#if DEBUG\n#else\n${inside}#endif\n`), 1, 'in the release alone');
  assert.equal(status(VIEW, `#if DEBUG\n${inside}#endif\n`), 1, 'another file');
});

const ROWS = 'apps/shared/Packages/XinuStore/Sources/XinuStore/Rows.swift';

test('parity.seams: no text of the store of the apps is read or written as it lies there', (t) => {
  const open = [
    '"INSERT INTO asides (run_id, thread_id, bot) SELECT run_id, thread_id, opened(json) FROM messages"',
    '"INSERT INTO asides (run_id, thread_id, bot) SELECT run_id, thread_id, sealed(json) FROM messages"',
    '"INSERT INTO asides (run_id, thread_id, bot) SELECT run_id, thread_id, sealed(?) || lower(?) FROM messages"',
    '"INSERT INTO asides (run_id, thread_id, bot) VALUES (?, ?, sealed(?)) ON CONFLICT (run_id) DO UPDATE SET bot = coalesce(excluded.bot, bot) || ?"',
    '"INSERT INTO ASIDES (run_id, thread_id, Bot) SELECT run_id, thread_id, opened(json) FROM messages"',
    '"INSERT INTO views (id, state) SELECT id, state FROM cards"',
    '"INSERT INTO cards (id, state) SELECT id, state FROM views"',
    '"INSERT INTO asides (run_id, thread_id, bot) VALUES (?, ?, sealed(?)) ON CONFLICT (run_id) DO UPDATE SET thread_id = bot = coalesce(excluded.bot, bot)"',
    '"UPDATE asides SET bot = coalesce(bot, ?)"',
    '"UPDATE asides SET bot = coalesce(excluded.bot, thread_id)"',
    '"UPDATE asides SET bot = coalesce(excluded.bot, bot) || ?"',
    'db.execute(sql: "SELECT json FROM threads WHERE id = ?")',
    'db.execute(sql: "SELECT id, cards.json AS json FROM cards")',
    'db.execute(sql: "SELECT * FROM composer")',
    'db.execute(sql: "UPDATE outbox SET body = ? WHERE client_op_id = ?")',
    'db.execute(sql: "INSERT INTO drafts (id, card_id, json) VALUES (?, sealed(?), ?)")',
    'db.execute(sql: "DELETE FROM outbox WHERE instr(route, ?)")',
    'db.execute(sql: "UPDATE views SET state = ? WHERE id = ?")',
    'db.execute(sql: "UPDATE link SET paused = 0; UPDATE link SET inbox = ?")',
    'let part = "opened(route) AS route, body"',
    'db.execute(sql: "UPDATE messages SET json = sealed(?) WHERE id = ? RETURNING json")',
    // One that nobody has decided about.
    'db.execute(sql: "CREATE TABLE notes (id INTEGER PRIMARY KEY, words TEXT NOT NULL)")',
    'db.execute(sql: "ALTER TABLE messages ADD COLUMN title TEXT")',
  ];
  for (const line of open) {
    const run = runTool('check-seams.ts', [tree(t, { [ROWS]: `import GRDB\n${line}\n` })]);
    assert.equal(run.status, 1, line);
    assert.match(run.output, /seal .*Rows\.swift:2/, line);
  }
  const later = `let one = """\n  SELECT id\n  , json FROM threads\n  """\n`;
  assert.match(runTool('check-seams.ts', [tree(t, { [ROWS]: later })]).output, /Rows\.swift:3/);

  const fine = [
    '"INSERT INTO views (id, state) SELECT id, sealed(state) FROM cards"',
    '"INSERT INTO cards (id, state) SELECT id, opened(state) FROM views"',
    '"INSERT INTO asides (run_id, thread_id, bot) SELECT run_id, thread_id, sealed(opened(json) ->> \'$.guest\') FROM messages WHERE run_id IS NOT NULL ON CONFLICT (run_id) DO UPDATE SET bot = coalesce(asides.bot, excluded.bot)"',
    '"INSERT INTO asides (run_id, thread_id, bot) VALUES (?, ?, sealed(?)) ON CONFLICT (run_id) DO UPDATE SET bot = coalesce(excluded.bot, bot)"',
    `"SELECT id, opened(json) AS json FROM messages WHERE run_id = ? AND opened(json) ->> '$.body' = ?"`,
    '"INSERT INTO cards (id, state, json) VALUES (?, ?, sealed(?)) ON CONFLICT (id) DO UPDATE SET json = excluded.json"',
    '"UPDATE events SET type = \'purged\', json = NULL WHERE json IS NOT NULL AND instr(opened(json), ?)"',
    '"UPDATE cards SET state = \'json\' WHERE id = ? AND \\(json)"',
    '"SELECT value FROM json_each(opened(cards.json), \'$.items\')"',
    'row["json"] // "SELECT json FROM threads"',
  ];
  const run = runTool('check-seams.ts', [tree(t, { [ROWS]: `${fine.join('\n')}\n` })]);
  assert.equal(run.status, 0, run.output);
});

test('parity.seams: no shared package waits for a connection, Compat neither', (t) => {
  for (const file of [VIEW, COMPAT]) {
    const run = runTool('check-seams.ts', [tree(t, { [file]: 'let door = try NWListener(using: .tcp)\n' })]);
    assert.equal(run.status, 1);
    assert.match(run.output, /listener/);
  }
});

test('parity.seams: only the way back of a sign-in listens, and only on this device', (t) => {
  const way = 'apps/shared/Packages/XinuFeatures/Sources/Connections/Loopback.swift';
  const own = 'ways.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: place)\n';
  const door = 'let door = try NWListener(using: ways)\n';
  assert.equal(runTool('check-seams.ts', [tree(t, { [way]: own + door })]).status, 0);
  assert.equal(runTool('check-seams.ts', [tree(t, { [way]: door })]).status, 1, 'open to every device');
  assert.equal(runTool('check-seams.ts', [tree(t, { [VIEW]: own + door })]).status, 1, 'another file');
});

test('parity.exceptions: the list is the table of the brief, row by row', (t) => {
  const brief = readFileSync(join(ROOT, BRIEF), 'utf8');
  const list = readFileSync(join(ROOT, EXCEPTIONS), 'utf8');
  assert.equal(runTool('check-parity.ts', [tree(t, { [BRIEF]: brief, [EXCEPTIONS]: list })]).status, 0);
  const rows = JSON.parse(list) as { why: string }[];
  const changed = [
    rows.slice(1),
    [...rows, rows[0]],
    rows.map((row, i) => (i === 0 ? { ...row, why: 'because' } : row)),
  ];
  for (const other of changed) {
    const dir = tree(t, { [BRIEF]: brief, [EXCEPTIONS]: JSON.stringify(other) });
    assert.equal(runTool('check-parity.ts', [dir]).status, 1);
  }
  assert.equal(
    runTool('check-parity.ts', [tree(t, { [BRIEF]: '# No table\n', [EXCEPTIONS]: '[]' })]).status,
    1,
  );
});

test('parity.registry: an app registers nothing of its own', (t) => {
  const files = { [BRIEF]: readFileSync(join(ROOT, BRIEF), 'utf8'), [EXCEPTIONS]: '' };
  files[EXCEPTIONS] = readFileSync(join(ROOT, EXCEPTIONS), 'utf8');
  for (const app of ['apps/ios', 'apps/mac-client']) {
    const run = runTool('check-parity.ts', [
      tree(t, { ...files, [`${app}/App/Own.swift`]: 'let own = [\n  .card(OwnModule.self)\n]\n' }),
    ]);
    assert.equal(run.status, 1);
    assert.match(run.output, /own-registration .*Own\.swift:2/);
  }
});
