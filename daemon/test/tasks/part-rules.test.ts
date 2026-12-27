import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NOTE_TOKENS } from '../../src/prompt/built-in-sources.ts';
import { textTokens } from '../../src/prompt/estimate.ts';
import { noteOfPart, rulesForPart, rulesToGive } from '../../src/tasks/note.ts';
import type { TaskJson } from '../../src/tasks/schema/types.ts';
import { textOf } from '../support/loop-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { calls, decidesBy, proposal, says, teachDay } from '../support/teach-day.ts';
import { TRAVEL, TRAVEL_WRITTEN, made, typed } from './words.ts';

// A part of the work that a run gives away gets all the rules of the owner, word for word (R-376, point 2).

const RULES = ['never delete anything', 'never open example.net', 'show 3 options'];
const TEACHES = `Whenever I ask for a filing round, write all the parts, ${RULES.join(', ')}.`;
const ROUND = proposal({
  ...{ title: 'Filing round', when: 'Whenever I ask for a filing round' },
  steps: [{ words: 'write all the parts', source: null }],
  rules: RULES.map((words) => ({ words, check: null })),
});
const ORDER = 'Write the second drawer.';

test('part-rules: a part of taught work has every rule in each of its requests, and not only in the first', async (t) => {
  const parts: string[] = [];
  let given = 0;
  let written = 0;
  const talk = decidesBy(
    (words) => (words.startsWith('Whenever') ? { as: 'task' } : null),
    (): Turn =>
      given++ === 0
        ? calls('spawn_task', {
            ...{ op: 'spawn', title: 'Second drawer', instructions: ORDER },
            tools: ['files_write'],
          })
        : says('All right.'),
  );
  const d = await teachDay(t, {
    writes: () => ROUND,
    chat: (seen) => {
      const text = textOf(seen);
      if (!text.includes('has given you this part')) return talk(seen);
      parts.push(text);
      if (written >= 5) return says('The drawer is written.');
      written += 1;
      return calls('files_write', { op: 'write', path: `page-${written}.md`, content: 'A page.\n' });
    },
  });
  const tail = (): string => d.lines.slice(-8).join('');
  for (const part of ['bots', 'delegation']) assert.equal(await d.host.need(part), 'ready', part);
  assert.equal(await d.ask(await d.thread(), TEACHES), 'succeeded', tail());
  assert.equal(await d.ask(await d.thread(), 'Filing round, please.'), 'succeeded', tail());

  // Whoever gave the part away does not wait for it.
  const [child] = d.rows("SELECT id FROM runs WHERE link = 'spawn'");
  assert.equal(await d.settled(String(child?.['id'])), 'succeeded', tail());
  assert.equal(parts.length, 6, 'every request of the part');
  for (const [n, text] of parts.entries()) {
    assert.ok(text.includes(ORDER), `its order in request ${n + 1}`);
    for (const rule of RULES)
      assert.equal(text.split(`Rule: ${rule}`).length - 1, 1, `"${rule}" once in request ${n + 1}`);
  }
});

test('part-rules: none is ever left out, and what has no room for all of them does not go', () => {
  const { task } = made([typed(TRAVEL)], TRAVEL_WRITTEN);
  assert.match(rulesForPart([task]) ?? '', /a part of "Trip search"[^]*\nRule: Never book anything\.?$/);
  assert.equal(rulesForPart([{ ...task, rules: [] }]), null);
  assert.equal(rulesForPart([]), null);
  const [rule] = task.rules;
  assert.ok(rule);
  const many = (count: number): TaskJson => ({
    ...task,
    rules: Array.from({ length: count }, (_, n) => ({
      ...rule,
      ...{ id: `r${n + 1}`, words: `Never write about drawer ${n + 1}${' or what lies in it'.repeat(20)}` },
    })),
  });
  const twelve = many(12);
  const shown = rulesToGive([task, twelve]) ?? '';
  assert.ok(textTokens(shown) > NOTE_TOKENS, 'more than the note of a run may be');
  for (const { words } of [rule, ...twelve.rules]) assert.equal(shown.split(`Rule: ${words}`).length - 1, 1);
  // The note of the run itself stays beside them.
  assert.equal(noteOfPart(shown, 'A note.'), `${shown}\nA note.`);

  const refused = (): unknown => rulesToGive([many(60)]);
  assert.throws(
    refused,
    /rules for this work take \d+ tokens and at most 4000 can go along[^]*Do the work yourself/,
  );
  assert.equal(rulesForPart([many(60)])?.split('Rule: ').length, 61, 'and there too none is cut');
});
