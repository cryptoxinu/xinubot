import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, View } from '@xinu/proto';
import { textOf } from '../support/loop-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';
import { sends, textAt } from './lab.ts';

test('the started daemon: a bot asks for help, sends a view, and a tap on it starts the next run', async (t) => {
  const view: JsonObject = {
    title: 'Spending in March',
    lead: 'sum',
    blocks: [
      {
        type: 'stat',
        id: 'sum',
        label: 'Spent',
        unit: 'EUR',
        value: { rule: 'sum', of: { block: 'shops', field: 'paid' } },
      },
      {
        ...{ type: 'list', id: 'shops', title: 'By shop' },
        rows: [
          { id: 'a', title: 'Books', cells: { paid: 30 } },
          { id: 'b', title: 'Bread', cells: { paid: 11 } },
        ],
      },
    ],
    actions: [{ id: 'why', label: 'Say why', does: { ask: 'Say why it was more than in February.' } }],
  };
  const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
  const d = await wholeDaemon(t, [
    sends('help', {}),
    sends('view', { view }),
    says('Here it is.'),
    says('Books.'),
  ]);
  await d.phone.sync();
  await d.ask(await d.thread(), 'What did I spend in March?');
  const asked = (): string => d.script.seen.map(textOf).join('');
  assert.match(asked(), /The app chooses layout and colour/);

  const [card] = d.rows("SELECT id, body FROM cards WHERE kind = 'view'");
  const id = textAt(JSON.parse(String(card?.['body'])) as JsonObject, 'viewId');
  const { view: shown } = (await d.phone.call('GET', `/views/${id}`)) as unknown as { view: View };
  const [sum] = shown.blocks;
  assert.equal(sum?.type === 'stat' && typeof sum.value === 'object' && sum.value.result, 41);
  // An app that does not know the kind yet gets it in words, on the card and not in its body.
  const [made] = d.rows("SELECT payload FROM events WHERE type = 'card.created'");
  const { card: told } = JSON.parse(String(made?.['payload'])) as { card: JsonObject };
  assert.equal(told['fallback'], 'Spending in March\nSpent: 41 EUR');

  const tapped = await d.phone.change('POST', `/views/${id}/act`, { rev: 1, action: 'why' });
  assert.equal(await d.settled(textAt(tapped, 'runId')), 'succeeded', d.lines.slice(-8).join(''));
  d.script.check();
  assert.match(asked(), /Say why it was more than in February/);
});
