import assert from 'node:assert/strict';
import { test } from 'node:test';
import { forget, item } from '../support/capture-lab.ts';
import type { MemoryLedgerEntry } from '../../src/ports.ts';
import { NOBODY } from '../support/fake-ledger.ts';
import { type MemoryTest, memoryStart } from '../support/memory-start.ts';

const SHEET = 'bots/primary/memory/work/MEMORY.md';
const LINES = '- Orla Quist is a baker in Lund.\n- The office opens at nine.\n';
const ASKS = 'What does Orla Quist do?';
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
