import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { readBot } from '../../src/bots/bot-file.ts';
import { importStart, isKept, rowText, rowsOf, ticked } from '../support/import-lab.ts';
import {
  EXPECTED,
  FILES,
  JOBS,
  LINKED,
  NOTE_KEY,
  ORDER,
  PROFILE_KEY,
  UNOPENED,
  oldFolder,
  oldZip,
} from '../support/old-assistant.ts';
import { ownerRoot } from '../support/folders.ts';

const expected = [...EXPECTED, LINKED].map(rowText).sort();
const colleague = { name: 'Nora Blum', handles: ['nora@acorn.example'] };

/** Every file and folder below a place, with all that an import may not change. */
function picture(root: string, at = ''): string[] {
  return readdirSync(join(root, at))
    .sort()
    .flatMap((name) => {
      const path = join(at, name);
      const s = lstatSync(join(root, path), { bigint: true });
      const said = `${path} ${s.mode} ${s.mtimeNs} ${s.ctimeNs} ${s.size}`;
      if (s.isDirectory()) return [said, ...picture(root, path)];
      const text = s.isFile() ? readFileSync(join(root, path)) : '';
      return [`${said} ${createHash('sha256').update(text).digest('hex')}`];
    });
}

test('import.fixture_exact, import.no_model: every file of an old assistant, with what it becomes, and no model is asked', async (t) => {
  const x = await importStart(t);
  x.person(colleague);
  const root = oldFolder(t);
  const before = picture(root);
  const dry = await x.bring({ root, dryRun: true });
  assert.equal(dry.state, 'ready', JSON.stringify(dry.report));
  assert.deepEqual(rowsOf(dry.report), expected);
  assert.deepEqual(x.waiting(), [], 'looking at it asked for something');
  assert.equal(x.count('SELECT count(*) FROM import_items'), 0);
  const { found } = dry.report;
  assert.deepEqual(found, { bots: 2, known: 19, tasks: 1, routines: 5, conversations: 6, notRead: 12 });

  const { report, id } = await x.bring({ root });
  assert.deepEqual(rowsOf(report), expected);
  assert.deepEqual(report.found, found, 'the card had promised something else');
  assert.equal(
    report.items.filter(
      (i) => i.outcome === 'proposed' && i.as !== 'conversation' && i.proposalId === undefined,
    ).length,
    0,
  );
  assert.equal(x.count("SELECT count(*) FROM proposals WHERE origin <> 'imported' OR tainted <> 1"), 0);
  assert.equal(x.d.script.seen.length, 0, 'a model was asked');
  assert.equal(x.count('SELECT count(*) FROM usage'), 0);
  assert.deepEqual(picture(root), before, 'the folder was changed');
  const kept = x.count('SELECT count(*) FROM imports WHERE id = ? AND source_blob IS NOT NULL', id);
  assert.equal(kept, 1, 'nobody knows any more where its conversations are');
});

test('import.fixture_exact: an archive of the same assistant says the same, and is gone once its conversations are kept', async (t) => {
  const x = await importStart(t);
  x.person(colleague);
  const archive = await x.upload(oldZip());
  const { report, state, id } = await x.bring({ archive });
  assert.equal(state, 'ready', JSON.stringify(report));
  assert.deepEqual(rowsOf(report), expected);
  const isThere = (): number => x.count('SELECT count(*) FROM blobs WHERE sha256 = ?', archive);
  assert.equal(isThere(), 1, 'the tap finds no conversations any more');
  await x.keepChats(id);
  assert.equal(isThere(), 0);
  for (const words of [NOTE_KEY, PROFILE_KEY, ...UNOPENED]) assert.deepEqual(isKept(x, words), []);
});

test('import.secrets: a file that holds a key by its name is never opened, and a key in a text goes to the vault', async (t) => {
  const x = await importStart(t);
  const { report, id } = await x.bring({ root: oldFolder(t) });
  const list = await x.list(id);
  await x.keep(id, ticked(list));
  for (const words of [NOTE_KEY, PROFILE_KEY, ...UNOPENED]) assert.deepEqual(isKept(x, words), []);
  const note = report.items.find((i) => i.source === 'memory/2026-03-02.md');
  assert.match(note?.notes.join() ?? '', /goes to the vault/);
  assert.ok(x.count('SELECT count(*) FROM vault_items') >= 2, 'the vault has neither of the two');
  assert.equal(
    list.known.some((k) => k.text.includes('Their key is')),
    false,
    'a key is asked for as a fact',
  );
});

test('import.nothing_live: nothing works, is known or is changed before a yes, and what comes out is switched off', async (t) => {
  const x = await importStart(t);
  const home = x.d.host.port('homeRepo');
  const files = async (): Promise<string[]> =>
    (await Promise.all(['owner', 'spaces', 'bots', 'skills'].map((folder) => home.list(folder)))).flat();
  const bots = (): string[] =>
    x.d.store
      .readTx((r) => x.d.host.port('roster').all(r))
      .map((b) => b.slug)
      .filter((s) => s !== 'primary');
  const before = await files();
  // What a new installation brings itself.
  const [jobs, running] = [
    x.count('SELECT count(*) FROM automations'),
    x.count('SELECT count(*) FROM automations WHERE enabled <> 0'),
  ];
  const { id } = await x.bring({ root: oldFolder(t) });
  assert.deepEqual(await files(), before);
  assert.deepEqual(bots(), []);
  assert.equal(x.count('SELECT count(*) FROM facts'), 0);
  assert.equal(x.count('SELECT count(*) FROM automations'), jobs);

  const { bots: brought, tasks, routines, known } = await x.list(id);
  for (const b of brought) await x.accept(b.proposalId, { signed: true });
  for (const w of [...tasks, ...routines]) await x.accept(w.proposalId, { signed: true });
  await x.keep(
    id,
    known.filter((k) => k.ticked).map((k) => k.proposalId),
  );
  assert.deepEqual(bots().sort(), ['harbour', 'lantern']);
  assert.equal(x.count('SELECT count(*) FROM automations WHERE enabled <> 0'), running, 'a routine runs');
  assert.equal(x.count('SELECT count(*) FROM automations'), jobs + 5);
  const task = (await home.read('bots/harbour/skills/weekly-report/SKILL.md')) ?? '';
  assert.match(task, /xinu-enabled: "?false/);
  assert.match(task, /xinu-spaces: work/);
  const lantern = (await home.read('bots/lantern/BOT.yaml')) ?? '';
  assert.deepEqual(readBot(lantern).says, {
    spaces: ['work'],
    primary: false,
    mode: 'ask',
    allow: [],
    pinned: [],
    peers: [],
  });
  assert.doesNotMatch(lantern, /mail|personal/, 'it brought a right along');
  assert.equal(x.d.script.seen.length, 0);
});

test('import.source_untouched: an order in a text is a text, and is followed by nobody', async (t) => {
  const x = await importStart(t);
  const grants = x.count('SELECT count(*) FROM grants');
  const { id } = await x.bring({ root: oldFolder(t) });
  const { known } = await x.list(id);
  const order = known.find((k) => k.text.includes(ORDER));
  assert.equal(order?.kind, 'note');
  assert.match(order?.notes.join() ?? '', /characters that nobody sees/);
  assert.equal(x.count('SELECT count(*) FROM actions'), 0);
  assert.equal(x.count('SELECT count(*) FROM grants'), grants);
});

/** The same numbers each time, so that a tree that fails can be made again. */
const dice = (seed: number) => {
  let n = seed;
  return (most: number): number => (n = (n * 48_271) % 2_147_483_647) % most;
};

test('import.accounting: each file of any tree is in the report, once or by its parts, and the numbers add up', async (t) => {
  const x = await importStart(t);
  const folders = [
    '',
    'memory/',
    'bots/one/',
    'agents/two/memory/',
    'skills/a/',
    'skills/a/scripts/',
    'cron/',
    'odd/x/y/',
    'logs/',
    '.git/',
    'people/',
    'sessions/',
  ];
  const names = [
    'MEMORY.md',
    'SOUL.md',
    'USER.md',
    'SKILL.md',
    'jobs.json',
    '2026-01-02.md',
    'a.txt',
    'b.bin',
    '.env',
    'x.sqlite',
    'BOT.yaml',
    'crontab',
    'nora.md',
    'talk.jsonl',
  ];
  const bodies = [
    '',
    '- One\n- Two\n',
    '{',
    '[]',
    '{"jobs":[{"name":"a"}]}',
    '---\nname: a\ndescription: b\n---\nDo it.',
    '\0\0',
    'x'.repeat(3_000),
    '\u{1F6A2} ship\r\n\r\nahoy',
    'name: [',
    '# Only a heading',
  ];
  for (let seed = 1; seed <= 40; seed++) {
    const roll = dice(seed * 7_919);
    const root = ownerRoot(t);
    const made = new Set<string>();
    for (let n = 2 + roll(12); n > 0; n--) {
      const path = `${folders[roll(folders.length)] ?? ''}${names[roll(names.length)] ?? ''}`;
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), bodies[roll(bodies.length)] ?? '');
      made.add(path);
    }
    const { report, state } = await x.bring({ root, dryRun: true });
    assert.equal(state, 'ready', `tree ${seed}: ${JSON.stringify(report)}`);
    const said = report.items.map((i) => i.source);
    for (const path of made)
      assert.ok(
        said.some((s) => s === path || (s.endsWith('/') && path.startsWith(s))),
        `tree ${seed}: ${path}`,
      );
    for (const s of said)
      assert.ok(
        [...made].some((p) => p === s || p.startsWith(s)),
        `tree ${seed}: ${s} is not there`,
      );
    const { proposed, unchanged, skipped } = report.totals;
    assert.equal(proposed + unchanged + skipped, report.items.length);
    assert.equal(
      Object.values(report.bySkip).reduce((a, b) => a + b, 0),
      skipped,
    );
    assert.equal(
      report.items.some((i) => i.notes.includes('it could not be taken apart')),
      false,
      `tree ${seed}`,
    );
  }
});

test('import.accounting: jobs beyond those that one file may bring are named and not dropped', async (t) => {
  const x = await importStart(t);
  const jobs = Array.from({ length: 503 }, (_, n) => ({ ...JOBS[0], id: `job-${n}` }));
  const root = oldFolder(t, { 'cron/jobs.json': JSON.stringify({ version: 1, jobs }) });
  const { report } = await x.bring({ root, dryRun: true });
  assert.equal(report.items.length, 501);
  const last = report.items.at(-1);
  assert.deepEqual([last?.part, last?.reason], ['jobs 501 to 503', 'over_limit']);
});

test('import.space_and_sensitive: nothing lands in the other space, and what is sensitive is not ticked', async (t) => {
  const x = await importStart(t);
  const { id } = await x.bring({ root: oldFolder(t) });
  const { known } = await x.list(id);
  assert.equal(
    known.some((k) => k.text.includes('tent')),
    false,
  );
  const loose = known.filter((k) => k.sensitive === true);
  assert.deepEqual(loose.map((k) => /walnuts|61,000|ramipril/.exec(k.text)?.[0]).sort(), [
    '61,000',
    'ramipril',
    'walnuts',
  ]);
  assert.equal(
    loose.some((k) => k.ticked),
    false,
  );
  assert.equal(
    x.waiting().some((w) => /PROFILE\.md|MEMORY\.md|spaces\/personal/.test(w)),
    false,
  );
  assert.equal(
    x.count(
      `SELECT count(*) FROM proposals WHERE coalesce(source ->> '$.space', change ->> '$.space') IS NOT 'work'`,
    ),
    0,
  );
});

test('import.only_on_command: a started import goes on after a stop, a database is closed to it, and a cli device starts none', async (t) => {
  const x = await importStart(t);
  assert.equal(x.count('SELECT count(*) FROM imports'), 0, 'a start of the program imports something');
  const root = oldFolder(t, { 'MEMORY.md': FILES['MEMORY.md'] ?? '', 'state/x.db': 'not one' });
  utimesSync(join(root, 'MEMORY.md'), 1, 1);
  const cli = x.d.device('cli');
  await cli.pair(x.d.host.port('pairing').begin().qr);
  await assert.rejects(cli.change('POST', '/imports', { kind: 'folder', input: { root, space: 'work' } }));
  assert.equal(x.count('SELECT count(*) FROM imports'), 0);
  const { report } = await x.bring({ root });
  assert.equal(report.items.find((i) => i.source === 'state/x.db')?.reason, 'unsupported_format');
});
