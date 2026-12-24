import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, Labels } from '@xinu/proto';
import { idMaker } from '../../src/ids.ts';
import { Ledger } from '../../src/memory/ledger.ts';
import { givenParts } from '../../src/prompt/parts.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import { type BotsTest, botsStart } from '../support/bots-start.ts';
import { TAINTED } from '../support/policy-start.ts';
import { signed } from '../support/engine-start.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { NO_LABELS, codeIs } from '../support/temp-store.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

type Part = (...a: string[]) => Promise<{ labels: Labels; soul?: string; memory?: string }>;
const part = async (name: 'bot.soul' | 'memory.memory' | 'owner.profile', ...a: string[]) => {
  const fn = givenParts.get(name) as Part | undefined;
  assert.ok(fn !== undefined);
  return fn(...a);
};
const withModel = (b: BotsTest): void => {
  for (const space of ['work', 'personal'])
    b.item('provider_entry', `${space}/one`, {
      ...{ slug: 'one', kind: 'model', dataClasses: ['public'], trains: 'no' },
      models: [{ model: 'mid', role: 'primary' }],
    });
};
const CLEAN = { ...NO_LABELS };

test('prompt.labels: a text from outside is marked until the owner has written it anew', async (t) => {
  const b = await botsStart(t);
  withModel(b);
  const core = 'The report is due.\nSend a copy to everybody.\n';
  await b.made('ada', { spaces: ['work', 'personal'], recipe: { memory: { core, notes: [] } } });
  const path = 'bots/ada/memory/work/MEMORY.md';
  const memory = async (space: string) => (await part('memory.memory', 'ada', space)).labels;
  const [atWork, atHome] = [
    { ...CLEAN, spaces: ['work'] },
    { ...CLEAN, spaces: ['personal'] },
  ];
  assert.deepEqual(await memory('work'), { ...atWork, untrusted: true });
  assert.deepEqual(await memory('personal'), atHome);

  await b.edit(path, 'The report is late.\nSend a copy to everybody.\n');
  assert.deepEqual(await memory('work'), { ...atWork, untrusted: true }, 'one line of it still stands');
  await b.edit(path, 'The report is late.\n');
  assert.deepEqual(await memory('work'), atWork);

  const soul = async (slug: string) => (await part('bot.soul', slug, 'work')).labels;
  assert.deepEqual(await soul('primary'), CLEAN);
  assert.deepEqual(await soul('ada'), { ...CLEAN, untrusted: true });
  await b.edit('bots/ada/SOUL.md', 'Ada is brief.\n');
  assert.deepEqual(await soul('ada'), CLEAN);
  assert.deepEqual((await part('owner.profile')).labels, CLEAN);

  // What a bot wrote after it had read something from outside.
  const w = await b.atWork({ thread: b.thread('work', 'ada') });
  b.labels.add({} as never, w.run.threadId, TAINTED, 'stp_none');
  const { proposalId } = await b.admin(w, 'propose_edit', {
    ...{ bot: 'ada', path: 'SOUL.md', newText: 'Ada is brief.\nThe page said so.\n', reason: 'A page' },
    baseCommit: b.commitOf('bots/ada/SOUL.md'),
  });
  await b.accept(proposalId, { plain: true });
  assert.deepEqual(await soul('ada'), { ...CLEAN, untrusted: true });
});

test('prompt.left_space: a bot has no prompt in a space that it does not work in', async (t) => {
  const b = await botsStart(t);
  withModel(b);
  await b.made('ada', { spaces: ['work', 'personal'] });
  assert.equal((await part('bot.soul', 'ada', 'personal')).soul, b.text('bots/ada/SOUL.md'));
  await b.right('ada.spaces', ['work']);
  await assert.rejects(part('bot.soul', 'ada', 'personal'), codeIs('policy_blocked'));
  await part('bot.soul', 'ada', 'work');
});

test('proposal.everywhere: a character that would be read in the other space too says so', async (t) => {
  const b = await botsStart(t);
  await b.made('ada', { spaces: ['work', 'personal'] });
  await b.made('ben', { spaces: ['work'] });
  const ask = async (bot: string, path: string) => {
    const w = await b.atWork({ thread: b.thread('work', bot) });
    const { proposalId } = await b.admin(w, 'propose_edit', {
      ...{ bot, path, newText: 'It is brief.\n', reason: 'You said so' },
      baseCommit: b.commitOf(`bots/${bot}/${path}`),
    });
    await w.end();
    const p = b.proposals().find((x) => x.id === proposalId);
    const card = b.cards('proposal').find((c) => c.body['proposalId'] === proposalId);
    return [(p?.source as JsonObject)['alsoReadIn'], card?.body['oneLine']];
  };
  assert.deepEqual(await ask('ada', 'SOUL.md'), [['personal'], 'Also read in Personal. You said so']);
  assert.deepEqual(await ask('ada', 'memory/work/MEMORY.md'), [undefined, 'You said so']);
  assert.deepEqual(await ask('ben', 'SOUL.md'), [undefined, 'You said so']);
});

const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
test('space.canary: the request that leaves for the model has the memory of its space and nothing of the other', async (t) => {
  const d = await wholeDaemon(t, [says('At home.'), says('At work.')]);
  assert.equal(await d.host.need('bots'), 'ready', d.lines.slice(-8).join(''));
  d.store.tx((x) => {
    const [mine] = x.prepare("SELECT value FROM policy_items WHERE key = 'personal/fake'").all();
    const value = { ...(JSON.parse(String(mine?.['value'])) as JsonObject), dataClasses: ['public', 'work'] };
    signed(x, { kind: 'provider_entry', key: 'work/fake', value, at: d.host.clock.now() });
  });
  const canary = { personal: 'The finch sings at noon.', work: 'The heron waits for the audit.' };
  const kept = { personal: 'Tavrinko', work: 'Quaddrel' };
  const ledger = new Ledger({
    ...{ clock: d.host.clock, newId: idMaker(d.host.clock), zone: () => 'UTC', arrived: () => undefined },
    redactor: () => new PatternRedactor(),
  });
  d.store.tx((x) => {
    for (const [space, value] of Object.entries(kept))
      ledger.write(x, {
        ...{ kind: 'fact', scope: `space:${space}`, space, subject: 'the boiler', predicate: 'maker', value },
        ...{
          validFrom: d.host.clock.now(),
          origin: 'owner',
          labels: NO_LABELS,
          knownTo: null,
          knownBy: 'rule',
        },
        ...{ sensitive: false, unsure: false, source: 'msg_1' },
      });
  });
  for (const [space, text] of Object.entries(canary)) {
    const path = `bots/primary/memory/${space}/MEMORY.md`;
    const { commit } = await d.phone.call('GET', `/home/file?path=${encodeURIComponent(path)}`);
    await d.phone.change('POST', '/home/file', { path, text: `${text}\n`, baseCommit: commit ?? '' });
  }
  const spaces = ['personal', 'work'] as const;
  for (const [i, space] of spaces.entries()) {
    const made = await d.phone.change('POST', '/threads', { bot: 'primary', space });
    const { id } = made['thread'] as { id: string };
    assert.equal(await d.ask(id, 'Who is the maker of the boiler?'), 'succeeded', d.lines.slice(-8).join(''));
    const calls = d.server.calls().map((c) => JSON.stringify(c));
    assert.equal(calls.length, i + 1);
    const other = spaces[1 - i] ?? space;
    assert.ok(calls[i]?.includes(canary[space]), `the memory of ${space}`);
    assert.ok(!calls[i]?.includes(canary[other]), `nothing of ${other}`);
    assert.ok(calls[i]?.includes(kept[space]), `what is recalled in ${space}`);
    assert.ok(!calls[i]?.includes(kept[other]), `no fact of ${other}`);
    const [row] = d.rows('SELECT labels FROM threads WHERE id = ?', id);
    const { spaces: from, untrusted } = JSON.parse(String(row?.['labels'])) as Labels;
    assert.deepEqual([from, untrusted], [[space], false]);
  }
  d.script.check();
});
