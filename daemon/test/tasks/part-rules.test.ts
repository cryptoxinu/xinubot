import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DaemonModule } from '../../src/host.ts';
import { rulesForPart } from '../../src/tasks/note.ts';
import { asksCheckpoint, checkpoint, withShortLegs } from '../support/checkpoints.ts';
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

test('part-rules: a part of taught work has every rule in each of its requests, also after its first stretch', async (t) => {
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
    swap: (m: DaemonModule) => (m.name === 'agent-loop' ? withShortLegs(m, 2) : m),
    chat: (seen) => {
      if (asksCheckpoint(seen)) return says(checkpoint(`Pages up to ${written} are written.`));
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

  const [child] = d.rows("SELECT leg, state FROM runs WHERE link = 'spawn'");
  assert.equal(child?.['state'], 'succeeded', tail());
  assert.ok(Number(child['leg']) >= 2, `it was in ${String(child['leg'])} legs`);
  assert.equal(parts.length, 6, 'every request of the part');
  for (const [n, text] of parts.entries()) {
    assert.ok(text.includes(ORDER), `its order in request ${n + 1}`);
    for (const rule of RULES)
      assert.equal(text.split(`Rule: ${rule}`).length - 1, 1, `"${rule}" once in request ${n + 1}`);
  }
});

test('part-rules: a rule stands there whole or not at all, and how many are left out is said', () => {
  const { task } = made([typed(TRAVEL)], TRAVEL_WRITTEN);
  assert.match(rulesForPart([task]) ?? '', /a part of "Trip search"[^]*\nRule: Never book anything\.?$/);
  assert.equal(rulesForPart([{ ...task, rules: [] }]), null);
  assert.equal(rulesForPart([]), null);
  const [rule] = task.rules;
  assert.ok(rule);
  const rules = Array.from({ length: 12 }, (_, n) => ({
    ...rule,
    ...{ id: `r${n + 1}`, words: `Never write about drawer ${n + 1}${' or what lies in it'.repeat(20)}` },
  }));
  const shown = rulesForPart([{ ...task, rules }]) ?? '';
  const whole = rules.filter((r) => shown.includes(r.words)).length;
  assert.ok(whole > 0 && whole < 12, shown);
  assert.equal(shown.split('Rule: ').length - 1, whole, 'none is cut');
  assert.ok(shown.includes(`${12 - whole} more rules have no room here`), shown);
});
