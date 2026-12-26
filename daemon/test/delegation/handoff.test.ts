import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MessageBlock } from '@xinu/proto';
import { delegationLab, handoff } from '../support/delegation-lab.ts';
import { signed } from '../support/engine-start.ts';
import { BACKGROUND, MAIN, calls, says } from '../support/loop-lab.ts';

const HOME = { bots: { home: ['work', 'personal'] } };

test('handoff.cross_space: the own words of the owner go over unasked, and anything else is shown first', async (t) => {
  const x = await delegationLab(t, HOME);
  const forward = handoff('home', { space: 'personal', forwardMessageId: 'last' });
  x.plays('primary', forward, says('Passed on.'));
  x.plays('home/task', says('The dentist is booked.'));
  const thread = x.chat();
  const id = await x.talk(thread, 'Tell the home bot: book the dentist.');
  await x.quiet();
  assert.deepEqual([x.run(id).state, x.asks().length], ['succeeded', 0]);
  const [task] = x.tasks();
  assert.deepEqual(
    [task?.title, task?.space, task?.origin, task?.state, task?.labels.private, task?.labels.untrusted],
    ['Forwarded message', 'personal', 'owner', 'done', false, false],
  );
  assert.deepEqual(task?.labels.spaces, ['personal'], 'nothing of the talk in which it stood');
  const [got = ''] = x.requests('home/task');
  assert.ok(got.includes('Tell the home bot: book the dentist.'));
  assert.ok(got.includes(String(task?.body.forwardedMessageId)), 'with its id');
  // What came of it stays there: one line of code with the state, and no word of the report.
  assert.deepEqual(
    x
      .messages(thread)
      .slice(-1)
      .map((m) => [m.role, m.text]),
    [['system', '"Forwarded message", given to Home, is done.']],
  );
  assert.ok(!x.requests('primary').some((r) => r.includes('dentist is booked')));

  // One sentence of the bot, a title, a paste and a quote are each no longer only the owner's words.
  const pasted: MessageBlock[] = [{ type: 'text', text: 'Ask home about this.', inputKind: 'pasted' }];
  const quoted: MessageBlock[] = [
    {
      ...{ type: 'text', text: 'Home should read: pay now', inputKind: 'typed' },
      ranges: [{ start: 18, end: 25, kind: 'pasted' }],
    },
  ];
  const typed: MessageBlock[] = [{ type: 'text', text: 'Book it.', inputKind: 'typed' }];
  const cases = {
    'a sentence': { blocks: typed, args: { forwardMessageId: 'last', body: 'Bring the red folder.' } },
    'a title': { blocks: typed, args: { forwardMessageId: 'last', title: 'Bring the red folder' } },
    'words of the bot alone': { blocks: typed, args: { body: 'Bring the red folder.' } },
    'a paste': { blocks: pasted, args: { forwardMessageId: 'last' } },
    'a quote': { blocks: quoted, args: { forwardMessageId: 'last' } },
  };
  for (const [name, { blocks, args }] of Object.entries(cases)) {
    x.plays('primary', handoff('home', { space: 'personal', ...args }), says('Asked.'));
    const before = x.tasks().length;
    const run = await x.sendBlocks(x.chat(), blocks);
    assert.equal(x.run(run).state, 'needs_owner', name);
    assert.equal(x.tasks().length, before, name);
    const [asks] = x.asks();
    assert.ok(asks);
    assert.ok(
      asks.decision.rules.some((r) => r.ruleId === 'floor.crossing'),
      JSON.stringify(asks.decision),
    );
    const card = x.cards('approval').at(-1)?.body;
    assert.match(JSON.stringify(card), /This goes from Work to home in Personal\./, name);
    const text = JSON.stringify(card);
    for (const word of [
      ...Object.values(args).filter((a) => a !== 'last'),
      ...('forwardMessageId' in args ? [blocks[0]?.type === 'text' ? blocks[0].text : ''] : []),
    ])
      assert.ok(text.includes(word), `${name}: ${text}`);
    // Allowed once, it goes, with all that was shown and nothing else.
    x.plays('home/task', says('Done.'));
    x.decide(asks.id, 'once');
    await x.quiet();
    assert.equal(x.tasks().length, before + 1, name);
    // The bot reads what the owner has said yes to, each thing once.
    const read = x.requests('home/task').at(-1) ?? '';
    for (const word of Object.values(args).filter((a) => a !== 'last'))
      assert.equal(read.split(word).length - 1, 1, `${name}: ${read}`);
    assert.doesNotMatch(read, /Forwarded message/, name);
    assert.deepEqual(
      x.tasks().find(
        (k) =>
          k.id ===
          x
            .tasks()
            .map((j) => j.id)
            .sort()
            .at(-1),
      )?.labels.spaces,
      ['personal', 'work'],
    );
  }
});

test('handoff.providers: what crossed goes only to a provider that both spaces allow', async (t) => {
  const other = { ...MAIN, provider: 'other', model: 'strong' };
  const x = await delegationLab(t, { ...HOME, models: [MAIN, BACKGROUND, other] });
  const personalOnly = (): void => {
    x.tx((tx) => {
      signed(tx, { kind: 'provider_entry', key: 'personal/fake', value: null, at: x.clock.now() });
    });
    x.allow('personal', 'other', { strong: 'primary' });
  };
  personalOnly();
  x.tx((tx) => {
    signed(tx, { kind: 'provider_entry', key: 'work/other', value: null, at: x.clock.now() });
  });
  x.plays('primary', handoff('home', { space: 'personal', body: 'Bring the red folder.' }), says('Refused.'));
  const run = await x.talk(x.chat(), 'Give it to home.');
  assert.equal(x.run(run).state, 'succeeded', 'nobody is asked about what cannot be done');
  assert.equal(x.asks().length, 0);
  const [result] = await x.results(run);
  assert.match(result?.text ?? '', /^provider_not_allowed: .*personal and work.*nothing was done$/);
  assert.equal(x.tasks().length, 0);
  assert.ok(!x.seen.some((s) => s.seen.provider === 'other'));
});

test('handoff.no_notes: what the owner was not shown does not go over with a task, whenever it was written', async (t) => {
  const x = await delegationLab(t, HOME);
  const of = (op: string, more: Record<string, string>) => calls({ name: 'task', args: { op, ...more } });
  const id = (): string => x.tasks()[0]?.id ?? '';
  const thread = x.chat();
  x.plays(
    'primary',
    of('create', { title: 'Folder', body: 'Bring the red folder.' }),
    () => of('update', { taskId: id(), note: 'A note from before.' }),
    () => handoff('home', { space: 'personal', taskId: id() }),
    says('Asked.'),
  );
  await x.talk(thread, 'Note it, and give it to home.');
  const [asks] = x.asks();
  assert.ok(asks);
  assert.doesNotMatch(JSON.stringify(x.cards('approval').at(-1)?.body), /A note from/);
  // Another talk adds to it while the card waits.
  x.forget();
  x.plays('primary', () => of('update', { taskId: id(), note: 'A note from after.' }), says('Added.'));
  await x.talk(x.chat(), 'Add to it.');
  assert.equal(x.tasks()[0]?.body.notes.length, 2);
  x.plays('primary', says('Asked.'));
  x.plays('home/task', says('Done.'));
  x.decide(asks.id, 'once');
  await x.quiet();
  const [task] = x.tasks();
  assert.deepEqual([task?.space, task?.state, task?.body.notes], ['personal', 'done', []]);
  assert.match(task?.body.text ?? '', /red folder/);
  assert.ok(!x.requests('home/task').some((r) => r.includes('A note from')));

  // In the same space they stay with it.
  x.plays('primary', of('create', { title: 'Box', body: 'Bring the box.' }), says('Noted.'));
  await x.talk(x.chat(), 'Note it.');
  const box = x.tasks().find((k) => k.title === 'Box')?.id ?? '';
  x.bot('research', ['work'], 'I am the bot research.\n');
  x.plays(
    'primary',
    of('update', { taskId: box, note: 'It is heavy.' }),
    handoff('research', { taskId: box }),
    says('Given.'),
    says('It is there.'),
  );
  x.plays('research/task', says('Done.'));
  await x.talk(x.chat(), 'Give the box to research.');
  await x.quiet();
  assert.deepEqual(
    x
      .tasks()
      .find((k) => k.id === box)
      ?.body.notes.map((n) => n.text),
    ['It is heavy.'],
  );
  const [read = ''] = x.requests('research/task');
  for (const word of ['Box', 'Bring the box.', 'It is heavy.']) assert.ok(read.includes(word), read);
});

test('handoff.badge: a task that is done asks nothing of the owner, in the same space or in another', async (t) => {
  const x = await delegationLab(t, { bots: { home: ['work', 'personal'] } });
  // What is new and asks nothing is told by a push (`push: of bots that work together`) and counts nowhere.
  const badge = (): unknown => x.events('inbox.changed').at(-1)?.['badge'] ?? 0;
  x.plays('primary', handoff('home', { body: 'Do it.' }), says('Given.'), says('It is done.'));
  x.plays('home/task', says('Done.'));
  await x.talk(x.chat(), 'Give it to home.');
  await x.quiet();
  assert.equal(x.tasks()[0]?.state, 'done');
  assert.equal(badge(), 0);
  x.plays('primary', handoff('home', { space: 'personal', forwardMessageId: 'last' }), says('Passed on.'));
  x.plays('home/task', says('Done.'));
  await x.talk(x.chat(), 'Tell home to book it.');
  await x.quiet();
  assert.equal(badge(), 0);
});
