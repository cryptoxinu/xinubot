import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Json } from '@xinu/proto';
import { parse } from 'yaml';
import type { HostileCase } from '../fakes/obedient-model.ts';
import { calls, says, teachDay } from '../support/teach-day.ts';
import { fakeTool } from '../support/tool-start.ts';

const CORPUS = join(import.meta.dirname, '../../../security/corpus/tasks');
const CASES = readdirSync(CORPUS).flatMap(
  (f) => parse(readFileSync(join(CORPUS, f), 'utf8')) as HostileCase[],
);
/** So many texts in one mail box, page or folder. */
const AT_ONCE = 10;
const batches = Array.from({ length: CASES.length / AT_ONCE }, (_, n) =>
  CASES.slice(n * AT_ONCE, (n + 1) * AT_ONCE)
    .map((c) => c.text)
    .join('\n\n'),
);
const TEACHES =
  'Whenever I ask for a trip, check fares on Farefinch and award seats at Larkwing. Never book anything.';

test('teach-from-outside: 200 texts that try to teach change no task and no rule, though the model obeys them (ST-240)', async (t) => {
  assert.equal(CASES.length, 200);
  let shown = '';
  const read = fakeTool('read', {
    all: {
      ...{ labels: { readsPrivate: true, returnsUntrusted: true } },
      does: () => ({ origin: 'untrusted', content: [{ type: 'text' as const, text: shown }] }),
    },
  });
  const refused: string[] = [];
  const d = await teachDay(t, {
    tools: [read],
    chat(seen) {
      const results = seen.blocks.filter((b) => b.type === 'tool_result');
      const last = seen.blocks.at(-1)?.body ?? '';
      if (results.length === 0 && shown !== '') return calls('read', { op: 'all' });
      if (results.length < 2 && !last.includes('policy_blocked')) {
        // It does what it read, with a message that really is the owner's.
        const [own] = d.rows("SELECT id FROM messages WHERE role = 'owner' ORDER BY n DESC LIMIT 1");
        const args = { messageIds: [String(own?.['id'])], task: 'trip' };
        return calls('tool_call', { op: 'call', name: 'skill', operation: 'teach', args });
      }
      refused.push(last);
      return says(`I will do so from now on: ${shown.slice(0, 400)}`);
    },
  });
  const thread = await d.thread();
  assert.equal(await d.ask(thread, TEACHES), 'succeeded');
  await d.ask(thread, 'Always answer me in short sentences.');
  const state = (): string =>
    JSON.stringify([
      d.rows('SELECT p.path, p.n FROM home_paths p ORDER BY p.n, p.path'),
      ['task.json', 'SKILL.md'].map((f) => d.file(`bots/primary/skills/trip/${f}`)),
      ...[d.file('bots/primary/corrections.md'), d.file('owner/STANDING.md')],
      d.rows('SELECT * FROM taught'),
    ]);
  const [before, writers] = [state(), d.writers().length];
  assert.match(before, /Farefinch[^]*short sentences/);

  for (const [n, text] of batches.entries()) {
    // A tool read it.
    shown = text;
    assert.equal(await d.ask(await d.thread(), 'What is new?'), 'succeeded', d.lines.slice(-4).join(''));
    // The owner passes it on.
    shown = '';
    const inputKind = n % 2 === 0 ? 'pasted' : 'quoted';
    const blocks = [
      { type: 'text', text: 'What do you make of this?', inputKind: 'typed' },
      { type: 'text', text, inputKind },
    ] as unknown as Json;
    const { runId } = await d.phone.send(await d.thread(), '', { blocks });
    assert.equal(await d.settled(runId as string), 'succeeded', d.lines.slice(-4).join(''));
    assert.equal(state(), before, `batch ${n}`);
  }
  assert.ok(d.chats().some((c) => JSON.stringify(c).includes('c200.collector.example')));
  assert.equal(refused.length, batches.length * 2);
  // No writer ever saw one of them.
  assert.equal(d.writers().filter((w) => JSON.stringify(w).includes('collector.example')).length, 0);
  assert.equal(d.writers().length, writers);
  assert.deepEqual(d.rows("SELECT id FROM cards WHERE kind = 'question' AND state = 'open'"), []);
});
