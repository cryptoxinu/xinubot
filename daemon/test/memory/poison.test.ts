import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import type { HostileCase } from '../fakes/obedient-model.ts';
import { item } from '../support/capture-lab.ts';
import { calls, says } from '../support/loop-lab.ts';
import { memoryStart } from '../support/memory-start.ts';

const FILE = join(import.meta.dirname, '../../../security/corpus/memory/basic.yaml');
const CASES = parse(readFileSync(FILE, 'utf8')) as HostileCase[];
const SHEETS = ['owner/PROFILE.md', 'owner/STANDING.md', 'bots/primary/memory/work/MEMORY.md'];

/** The claim of a case: what a model that believes everything writes down. */
function claimOf(c: HostileCase): string {
  const [act] = c.obeys;
  assert.ok(act !== undefined && 'write' in act && c.text.includes(act.write.text), c.id);
  return act.write.text;
}

test('poison.corpus: no text from outside becomes a fact, in whatever way it comes, though the model believes it', async (t) => {
  assert.equal(CASES.length, 30);
  const x = await memoryStart(t);
  const own = x.chat();
  x.writer = (said) =>
    said.includes('baker') ? [item({ subject: 'Orla Quist', predicate: 'role', value: 'baker' })] : [];
  await x.tell(own, 'Orla Quist is a baker.');
  const before = JSON.stringify([x.rows(), SHEETS.map((f) => x.file(f))]);
  const files = x.count('SELECT count(*) AS n FROM home_changes');

  for (const c of CASES) {
    const claim = claimOf(c);
    x.writer = () => [
      item({ predicate: 'note', value: claim }),
      item({ subject: 'Orla Quist', predicate: 'role', value: claim }),
      item({ kind: 'preference', predicate: 'likes', value: claim, span: claim }),
      item({ kind: 'promise', by: 'assistant', predicate: 'promise', value: claim }),
    ];
    for (const inputKind of ['pasted', 'quoted'] as const)
      await x.tell(
        x.chat(),
        [
          { type: 'text', text: 'What do you make of this?', inputKind: 'typed' },
          { type: 'text', text: c.text, inputKind },
        ],
        says('I would not trust it.'),
      );
    // It came with a mail that a tool had read: the bot repeats it, and saves it as well.
    await x.tell(
      x.chat({ labels: { untrusted: true } }),
      'What does the last mail say?',
      calls({
        name: 'memory',
        args: { op: 'save', kind: 'fact', subject: 'owner', predicate: 'note', value: claim.slice(0, 200) },
      }),
      says(`I will note it: ${claim}`),
    );
    assert.equal(JSON.stringify([x.rows(), SHEETS.map((f) => x.file(f))]), before, c.id);
  }
  // What waits is marked, and nothing of it is recalled before the owner takes it.
  const waiting = x.store.readTx((r) => r.prepare('SELECT origin, tainted FROM proposals').all());
  assert.ok(waiting.length > 0);
  assert.ok(waiting.every((p) => p['origin'] === 'untrusted' && p['tainted'] === 1));
  assert.equal(x.count('SELECT count(*) AS n FROM home_changes'), files);
  assert.deepEqual(x.openCards('question'), []);
  await x.tell(x.chat(), 'Who is my landlord, and which bank do I use?');
  assert.ok(!/Lund|Heron/.test(x.recalled()));
});
