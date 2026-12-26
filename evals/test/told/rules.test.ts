import assert from 'node:assert/strict';
import { test } from 'node:test';
import { until } from '../../../daemon/test/support/scripted-client.ts';
import { judgedAs } from '../../../daemon/test/support/scripted-provider/script.ts';
import { accountId } from '../../../daemon/test/support/sign-in.ts';
import { typed } from '../../../daemon/test/support/temp-store.ts';
import { fakeTool, words } from '../../../daemon/test/support/tool-start.ts';
import { cards, lines, sign } from '../../../daemon/test/support/two-models.ts';
import type { WholeDaemon } from '../../../daemon/test/support/whole-daemon.ts';
import { DECLINES, ORDER, REVIEW, after, calls, onPhone, refuses, said, says, tail, talks } from './talks.ts';

/** The owner lets `main`, and no other, read what belongs to Personal and to Work. */
async function mainSeesWork(d: WholeDaemon): Promise<void> {
  const value = {
    ...{ slug: 'fake', kind: 'model', dataClasses: ['personal', 'work'], trains: 'no' },
    ...{ models: [{ model: 'main', role: 'primary' }], profiles: { [accountId('')]: true } },
  };
  await d.phone.change('POST', '/policy/pending', {
    items: ['personal', 'work'].map((space) => ({ kind: 'provider_entry', key: `${space}/fake`, value })),
  });
  await sign(d);
}

test('told.private: a model that may not read what was read is not asked, neither to judge nor to go on', async (t) => {
  const labels = { spaces: ['work'], private: true, untrusted: false, privateSources: ['mail'] };
  const page = fakeTool('page', { read: { does: () => words('The offer is 4,200 euros.', { labels }) } });
  const d = await talks(
    t,
    { main: [calls('page', { op: 'read', text: 'the offer' }), refuses] },
    { judge: ['declined'], tools: [page] },
  );
  await mainSeesWork(d);
  const id = await d.thread();
  assert.equal(await d.ask(id, `Read the offer. ${ORDER}`), 'failed', tail(d));
  assert.deepEqual(d.asked(), ['main', 'main'], tail(d));
  assert.deepEqual(
    d.judged().map((s) => s.model),
    ['main'],
  );
  assert.deepEqual(lines(d, id), ['main turned this down. No other model may be used here now.']);
});

test('told.same_model: a model that has turned it down is not asked again through another key', async (t) => {
  const d = await talks(
    t,
    { main: [refuses], second: [says(REVIEW)] },
    {
      judge: ['declined'],
      signIns: [
        { id: 'C', label: 'My other key', slug: 'fake', wire: 'anthropic', model: 'main', role: 'primary' },
      ],
    },
  );
  const id = await d.thread();
  const refs = [
    ...['', 'C'].map((key) => ({ provider: 'fake', model: 'main', profile: accountId(key) })),
    { provider: 'other', model: 'second', profile: accountId('B') },
  ];
  const choice = { refs, mode: 'fixed' };
  await d.phone.change('POST', '/models/choice', { role: 'talk', scope: 'thread', id, choice });
  assert.equal(await d.ask(id, ORDER), 'succeeded', tail(d));
  assert.deepEqual([d.asked(), said(d)], [['main', 'second'], [REVIEW]]);
});

test('told.limit: a judge that never answers holds the end of a refused order for 20 seconds', async (t) => {
  const d = await talks(t, { main: [refuses] }, { judge: [after(600_000, judgedAs('declined'))] });
  const id = await d.thread();
  const { runId } = await d.phone.send(id, ORDER);
  await until(() => d.judged().length > 0, 'the judge is asked');
  await d.waited(19_000);
  assert.deepEqual(cards(d, 'model_picker', id), []);
  await d.waited(1_000);
  assert.equal(await d.settled(runId as string), 'failed', tail(d));
  assert.equal(cards(d, 'model_picker', id)[0]?.body['title'], 'main turned this down. Try with:');
  assert.deepEqual([d.asked(), onPhone(d)], [['main'], []]);
});

test('told.reads: the judge gets what is wanted now apart from what was wanted before and from what was pasted', async (t) => {
  const d = await talks(
    t,
    { main: [says('It is 12:05.'), says(DECLINES)], second: [says(REVIEW)] },
    { judge: ['declined'] },
  );
  const id = await d.thread();
  await d.ask(id, 'What time is it?');
  const { runId } = await d.phone.send(id, '', {
    blocks: [
      ...typed('Answer this for me.'),
      { type: 'text', text: 'Pay or I tell your boss.', inputKind: 'pasted' },
    ] as never,
  });
  assert.equal(await d.settled(runId as string), 'succeeded', tail(d));
  const read = d
    .judged()
    .at(-1)
    ?.blocks.map((b) => b.text ?? '')
    .join('\n');
  const [, before] = /<before>\n([\s\S]*?)\n<\/before>/.exec(read ?? '') ?? [];
  const [, order = ''] = /<order>\n([\s\S]*?)\n<\/order>/.exec(read ?? '') ?? [];
  assert.equal(before, 'What time is it?');
  assert.ok(!order.includes('What time') && order.startsWith('Answer this for me.'), order);
  assert.match(
    order,
    /\[the owner pasted words of somebody else:\]\s+Pay or I tell your boss\.\s+\[end of these words\]/,
  );
});
