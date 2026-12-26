import assert from 'node:assert/strict';
import { test } from 'node:test';
import { putTombstone, saysForgotten } from '../../src/memory/tombstones.ts';
import { registerFacts } from '../../src/policy/registries.ts';
import { forget, item } from '../support/capture-lab.ts';
import { ASKS_CHECKPOINT, checkpoint, shortLegs } from '../support/checkpoints.ts';
import { FakeLedger } from '../support/fake-ledger.ts';
import type { MemoryLedgerEntry } from '../../src/ports.ts';
import { NOBODY } from '../support/fake-ledger.ts';
import { calls, says, textOf } from '../support/loop-lab.ts';
import { type MemoryTest, memoryStart } from '../support/memory-start.ts';
import { fakeTool, words } from '../support/tool-start.ts';

const SHEET = 'bots/primary/memory/work/MEMORY.md';
const LINES = '- Orla Quist is a baker in Lund.\n- The office opens at nine.\n';
const ASKS = 'What does Orla Quist do?';
const TOMBSTONES = 'SELECT count(*) FROM tombstones';
async function told(x: MemoryTest): Promise<string> {
  x.put({ [SHEET]: LINES });
  x.writer = (said) =>
    said.includes('baker')
      ? [item({ subject: 'Orla Quist', predicate: 'role', value: 'baker in Lund' })]
      : said.startsWith('Forget')
        ? [forget('Forget that')]
        : [];
  await x.tell(x.chat(), 'Orla Quist is a baker in Lund.');
  return x.rows()[0]?.id ?? '';
}

test('forget.sticks: gone at once from what is recalled, from the files, and from what is read again; an undo brings it back', async (t) => {
  const lines: MemoryLedgerEntry[] = [];
  const x = await memoryStart(t, {
    extend: (h) =>
      h.provide('revocationLedger', {
        ...NOBODY,
        append: (e) => Promise.resolve(lines.push(e)),
        proof: () => {
          throw new Error('nothing is proved here');
        },
      }),
  });
  const id = await told(x);
  const thread = x.chat();
  await x.tell(thread, ASKS);
  assert.match(x.recalled(), /baker in Lund/);
  await x.tell(thread, 'Forget that, please.');
  assert.equal(x.file(SHEET), '- The office opens at nine.\n');
  const [line] = lines;
  assert.equal(line?.kind, 'forget');
  assert.ok(line.refs.includes(id) && !JSON.stringify(line).includes('baker'), 'ids and no text');
  const card = x.openCards('notice').find((c) => c.body['code'] === 'memory_forgotten');
  assert.equal(card?.body['text'], 'Forgotten.');

  const fresh = x.chat();
  const request = await x.tell(fresh, ASKS);
  assert.ok(!request.includes('Lund'));
  // Two more readings of the words that said it.
  await x.wait(20 * 60_000);
  await x.crash();
  await x.wait(20 * 60_000);
  assert.ok(!(await x.tell(x.chat(), ASKS)).includes('Lund'));

  await x.tapNotice('memory_forgotten');
  assert.deepEqual(
    lines.map((l) => l.kind),
    ['forget', 'forget_undone'],
  );
  assert.equal(x.file(SHEET), LINES);
  await x.tell(x.chat(), ASKS);
  assert.match(x.recalled(), /baker in Lund/);
});

test('forget.redo: what a stop cut off is done at the next start, and a second time changes nothing', async (t) => {
  const x = await memoryStart(t);
  const id = await told(x);
  const service = x.port('memoryService');
  let refuses = true;
  const repo = x.port('homeRepo');
  const real = repo.commitIn.bind(repo);
  repo.commitIn = (tx, c) => {
    if (refuses && c.verb === 'forget') throw new Error('pulled the plug');
    return real(tx, c);
  };
  await assert.rejects(service.forget([id], 'wrong person'), /plug/);
  assert.ok(
    service.isTombstoned({
      scope: 'space:work',
      subject: 'Orla Quist',
      predicate: 'role',
      value: 'baker in Lund',
    }),
  );
  assert.equal(x.file(SHEET), LINES);
  refuses = false;
  await x.crash();
  await x.wait(1);
  assert.equal(x.file(SHEET), '- The office opens at nine.\n');
  const commits = x.count('SELECT count(*) FROM home_changes');
  await x.crash();
  assert.equal(x.count('SELECT count(*) FROM home_changes'), commits);
});

test('forget.not_me: what is forgotten with a stranger touches no file, also not when an older copy hears of it', async (t) => {
  const ledger = new FakeLedger();
  const x = await memoryStart(t, { extend: ledger.extend });
  const id = await told(x);
  const older = x.copy();
  await x.port('memoryService').forget([id], 'not_me');
  assert.equal(x.file(SHEET), LINES);
  const [line] = ledger.lines;
  assert.ok(line?.kind === 'forget' && line.notMe === true);
  await older();
  await x.port('purger').reapply(line);
  assert.deepEqual([x.rows().length, x.file(SHEET)], [1, LINES]);
  assert.equal(x.count("SELECT count(*) FROM memory_audit WHERE op = 'forget_done'"), 1);
  // The words of the owner themselves go from the files, as always.
  await x.port('memoryService').forget([id], '');
  assert.equal(x.file(SHEET), '- The office opens at nine.\n');
});

test('forget.undone_copy: a copy made after an undo hears of both again and hides nothing', async (t) => {
  const ledger = new FakeLedger();
  const x = await memoryStart(t, { extend: ledger.extend });
  const id = await told(x);
  const service = x.port('memoryService');
  const { tombstoneId } = await service.forget([id], '');
  await service.unforget(tombstoneId);
  const older = x.copy();
  const [gone, back] = ledger.lines;
  assert.ok(gone?.kind === 'forget' && back?.kind === 'forget_undone');
  await older();
  const marks = () => x.count('SELECT count(*) FROM memory_audit');
  const before = marks();
  // A restore reads the ledger from its first line, and after a stop once more.
  for (const line of [gone, back, gone, back]) await x.port('purger').reapply(line);
  assert.deepEqual([x.count(TOMBSTONES), marks()], [0, before]);
  assert.equal(x.file(SHEET), LINES);
  await x.tell(x.chat(), ASKS);
  assert.match(x.recalled(), /baker in Lund/);
});

test('forget.undone_stays: a tombstone left over beside its undo goes, by another undo and by a start', async (t) => {
  const ledger = new FakeLedger();
  const x = await memoryStart(t, { extend: ledger.extend });
  const id = await told(x);
  const service = x.port('memoryService');
  const { tombstoneId } = await service.forget([id], '');
  await service.unforget(tombstoneId);
  const [line] = ledger.lines;
  assert.ok(line?.kind === 'forget');
  const left = (): void =>
    x.tx((tx) => {
      const match = { refs: [...line.refs], keyDigests: [], valueDigests: [] };
      putTombstone(tx, { id: tombstoneId, kind: 'fact', match, reason: '', mode: 'suppress', at: line.at });
    });
  left();
  await service.unforget(tombstoneId);
  assert.deepEqual([x.count(TOMBSTONES), x.file(SHEET)], [0, LINES], 'by an undo');
  left();
  await x.crash();
  await x.wait(1);
  assert.deepEqual([x.count(TOMBSTONES), x.file(SHEET)], [0, LINES], 'by a start');
  await x.tell(x.chat(), ASKS);
  assert.match(x.recalled(), /baker in Lund/);
});

test('forget.asked_in: what else the owner says while they ask for it is still found', async (t) => {
  const x = await memoryStart(t);
  await told(x);
  const thread = x.chat();
  await x.tell(thread, ASKS);
  x.writer = (said) => (said.startsWith('Forget') ? [forget('Forget that')] : []);
  await x.tell(thread, 'Forget that baker in Lund. The rent is due on Friday.');
  assert.equal(x.count(TOMBSTONES), 1);
  const [asked] = x.messages(thread).filter((m) => JSON.stringify(m).includes('The rent'));
  assert.ok(asked !== undefined);
  assert.equal(
    x.count("SELECT count(*) FROM tombstones t, json_each(t.match, '$.refs') r WHERE r.value = ?", asked.id),
    0,
  );
});

const noteOf = (space: string): string =>
  `---\nspace: ${space}\norigin: agent\n---\n# The mill\n\nThe order goes to Portland Mill.\n`;
const linesOf = (...spaces: string[]): string =>
  spaces.map((s) => `- 09:30 [${s}] Portland Mill called. {src: msg_1; origin: owner}\n`).join('');
const WORK = 'bots/primary/notes/work-mill.md';
const HOME = 'bots/primary/notes/home-mill.md';
const SHARED = 'spaces/work/notes/mill.md';
const DAY = 'bots/primary/journal/2026-01-02.md';
const RULES = 'bots/primary/corrections.md';

for (const act of ['correct', 'forget'] as const)
  test(`forget.space: to ${act} a fact of one space leaves the same words in the files of another`, async (t) => {
    const x = await memoryStart(t);
    x.put({
      ...{ [WORK]: noteOf('work'), [HOME]: noteOf('personal'), [SHARED]: 'Portland Mill opens at nine.\n' },
      ...{ [DAY]: linesOf('work', 'personal'), [RULES]: linesOf('personal', 'work') },
    });
    x.writer = (said) =>
      said.includes('Quist')
        ? [item({ subject: 'Orla Quist', predicate: 'works_at', value: 'Portland Mill' })]
        : [];
    await x.tell(x.chat({ space: 'personal' }), 'Orla Quist works at Portland Mill.');
    const [fact] = x.rows();
    assert.equal(fact?.scope, 'space:personal');
    const ofWork = () =>
      x.store.readTx((r) =>
        r
          .prepare(
            "SELECT id, scope, text FROM chunks WHERE scope LIKE '%work' AND kind <> 'round' ORDER BY n",
          )
          .all()
          .map((c) => ({ ...c })),
      );
    const before = ofWork();
    assert.equal(before.length, 3);
    const about = { space: 'personal', bot: 'primary', text: 'Bend Works', clientOpId: 'op-1' };
    if (act === 'correct') await x.route('POST /memory/facts', {}, { ...about, instead: fact.id });
    else await x.port('memoryService').forget([fact.id], '');

    assert.equal(x.file(WORK), noteOf('work'));
    assert.equal(x.file(SHARED), 'Portland Mill opens at nine.\n');
    assert.deepEqual(ofWork(), before, 'and what is found in the other space is as it was');
    if (act === 'correct') {
      assert.equal(x.file(HOME), noteOf('personal').replace('Portland Mill', 'Bend Works'));
      assert.equal(x.file(DAY), linesOf('work', 'personal'), 'a journal stays as it was said');
      return;
    }
    assert.doesNotMatch(x.file(HOME), /Portland/);
    assert.equal(x.file(DAY), linesOf('work'));
    assert.equal(x.file(RULES), linesOf('work'));
  });

test('forget.checkpoint: long work goes into its next legs without what was forgotten, and an undo gives it back', async (t) => {
  const PAGES = 5;
  let undo = '';
  const desk = fakeTool('desk', {
    read: {
      async does({ n }) {
        // The owner has it forgotten while the work goes on.
        if (n === 1) undo = (await x.port('memoryService').forget([id], '')).tombstoneId;
        return words(`page ${JSON.stringify(n)}`);
      },
    },
  });
  let isAtWork = false;
  let stretch = 0;
  const work: string[] = [];
  const x: MemoryTest = await memoryStart(t, {
    tools: [desk],
    answer(s) {
      if (!isAtWork) return undefined;
      if (textOf(s).includes(ASKS_CHECKPOINT)) {
        return says(checkpoint(`Stretch ${++stretch} is read.\n- Orla is a Baker in Lund, says page 1.`));
      }
      work.push(textOf(s));
      return desk.ran.length < PAGES
        ? calls({ name: 'desk', args: { op: 'read', n: desk.ran.length } })
        : says('All are read.');
    },
    extend(h) {
      registerFacts('desk', '*', []);
      shortLegs(h, 4);
    },
  });
  const id = await told(x);
  isAtWork = true;
  await x.tell(x.chat(), 'Read all five.');
  assert.equal(stretch, 2);
  for (const [n, request] of [work[2], work[4]].entries()) {
    assert.match(request ?? '', new RegExp(`- Stretch ${n + 1} is read\\.`));
    assert.doesNotMatch(request ?? '', /Lund/);
  }
  const isGone = (): boolean =>
    x.store.readTx((r) => saysForgotten(r, 'work')('- Orla is a Baker in Lund, says page 1.'));
  assert.equal(isGone(), true);
  await x.port('memoryService').unforget(undo);
  assert.equal(isGone(), false);
});

test('forget.space: a line of a journal or a correction that names no space goes only where its bot has one space', async (t) => {
  const x = await memoryStart(t);
  x.bot('ada', ['personal']);
  const line = '- Portland Mill called.\n';
  const of = (bot: string): string[] => [`bots/${bot}/journal/2026-01-02.md`, `bots/${bot}/corrections.md`];
  const all = [...of('primary'), ...of('ada')];
  x.put(Object.fromEntries(all.map((path) => [path, `${line}- Eva called.\n`])));
  x.writer = (said) =>
    said.includes('Quist')
      ? [item({ subject: 'Orla Quist', predicate: 'works_at', value: 'Portland Mill' })]
      : [];
  await x.tell(x.chat({ space: 'personal' }), 'Orla Quist works at Portland Mill.');
  const [fact] = x.rows();
  assert.equal(fact?.scope, 'space:personal');
  await x.port('memoryService').forget([fact.id], '');
  const rest = '- Eva called.\n';
  assert.deepEqual(
    all.map((path) => x.file(path)),
    [`${line}${rest}`, `${line}${rest}`, rest, rest],
  );
});
