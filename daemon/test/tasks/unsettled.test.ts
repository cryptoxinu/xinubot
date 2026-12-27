import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { ApprovalCard, JsonObject } from '@xinu/proto';
import { NOT_SAID, type Settles, isOver, item, namedIn, row, settledIn } from '../support/capture-lab.ts';
import { until } from '../support/model-lab.ts';
import { type TeachDay, calls, decidesBy, proposal, says, teachDay } from '../support/teach-day.ts';
import { factsOf, fakeTool } from '../support/tool-start.ts';

// A task takes what the owner told before, and of two things that may not both hold the newest, with the doubt (R-644).

const airport = (value: string, before?: string): JsonObject =>
  item({
    ...{ predicate: 'home_airport', value },
    ...(before === undefined ? {} : { updates: row(before) }),
  });
const FINDS: Record<string, JsonObject> = {
  'My home airport is Porto': airport('Porto'),
  'My home airport is Lisbon': airport('Lisbon', 'Porto'),
};
/** What the whole daemon does with a flight task once the owner has told of two airports. */
async function day(t: TestContext, settles: Settles) {
  const post = fakeTool(
    'post',
    { send: { effect: 'external_effect' } },
    {
      facts: () =>
        Promise.resolve(
          factsOf({ target: { to: 'the desk' }, payload: new TextEncoder().encode('Lisbon, 90 euros') }),
        ),
    },
  );
  const asked: string[] = [];
  const d = await teachDay(t, {
    tools: [post],
    writes: () =>
      proposal({
        ...{ title: 'Flight search', when: 'Whenever I ask for a flight' },
        sources: [{ label: 'Wayline', name: null, site: null }],
        inputs: [{ name: 'home airport', type: 'airport', required: true, choices: [], assume: null }],
      }),
    reads(request) {
      const over = settledIn(request, settles);
      if (over instanceof Error) throw over;
      if (over !== null) return over;
      const said = /<owner_said>\n([^]*)\n<\/owner_said>/.exec(request)?.[1];
      if (said === undefined) return undefined;
      const found = Object.entries(FINDS).flatMap(([words, i]) => (said.includes(words) ? [i] : []));
      return { items: namedIn(request, found) };
    },
    chat: decidesBy(
      (words) => (words.startsWith('Whenever') ? { as: 'task' } : null),
      (seen) => {
        const all = seen.blocks.map((b) => b.text ?? '').join('\n');
        if (!all.includes('Flight search, please')) return says('All right.');
        asked.push(all);
        return asked.length > 1 ? says('Booked.') : calls('post', { op: 'send', text: 'x' });
      },
    ),
  });
  const tell = async (words: string): Promise<void> => {
    assert.equal(await d.ask(await d.thread(), words), 'succeeded', d.lines.slice(-8).join(''));
    await until('the reading', () => d.rows('SELECT 1 FROM memory_due WHERE read = 0').length === 0);
  };
  await tell('Whenever I ask for a flight, look at Wayline, from my home airport.');
  await tell('My home airport is Porto.');
  await tell('My home airport is Lisbon.');
  assert.equal(await d.ask(await d.thread(), 'Flight search, please.'), 'needs_owner', tail(d));
  const [card] = d.rows("SELECT body FROM cards WHERE kind = 'approval' AND state = 'open'");
  assert.equal(post.ran.length, 0);
  const { rule } = JSON.parse(String(card?.['body'])) as ApprovalCard;
  assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', tail(d));
  assert.equal(post.ran.length, 1);
  return { note: asked[0] ?? '', rule };
}
const tail = (d: TeachDay): string => d.lines.slice(-8).join('');

test('tasks.unsettled: a task takes the newest of two airports, and its note and its card say that it is not settled', async (t) => {
  const { note, rule } = await day(t, NOT_SAID);
  assert.match(note, /home airport: Lisbon \(from: memory; [^)]*not settled/);
  assert.match(rule, /goes by Lisbon for "home airport".* not settled/);
});

test('tasks.settled: once the owner has said that the first is over, the task takes the other without a doubt', async (t) => {
  const { note, rule } = await day(t, (_, words) => isOver(words));
  assert.match(note, /home airport: Lisbon \(from: memory\)/);
  assert.doesNotMatch(rule, /not settled/);
});
