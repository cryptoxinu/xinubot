import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { registerSpaceGate, spaceOpened } from '../../src/engine/registry.ts';
import { item } from '../support/capture-lab.ts';
import { memoryStart } from '../support/memory-start.ts';
import { NO_LABELS, codeIs } from '../support/temp-store.ts';
import type { NewFact } from '../../src/memory/types.ts';

const DAY = 86_400_000;
const LABELS = { ...NO_LABELS, untrusted: true };
const FACT: Omit<NewFact, 'subject' | 'predicate' | 'value' | 'validFrom'> = {
  ...{ kind: 'fact', scope: 'space:work', space: 'work', origin: 'untrusted', labels: LABELS },
  ...{ sensitive: false, knownTo: null, knownBy: 'rule', unsure: false, source: 'msg_mail' },
};

const lineOf = (c: { body: JsonObject } | undefined): string => c?.body['oneLine'] as string;

test('proposal.wanted: it shows under the answer when the question is about it, once in a session, and in no prompt', async (t) => {
  const x = await memoryStart(t);
  const service = x.port('memoryService');
  const claims = (f: Partial<NewFact> & Pick<NewFact, 'subject' | 'predicate' | 'value'>) =>
    service.write({ ...FACT, validFrom: x.clock.now(), ...f });
  for (let i = 0; i < 30; i++)
    await claims({ subject: `Person${i} Nobody`, predicate: 'role', value: `clerk number ${i}` });
  const orla = await claims({ subject: 'Orla Quist', predicate: 'works_at', value: 'Beta Capital' });
  assert.equal(orla.status, 'queued');
  assert.deepEqual([x.openCards('proposal').length, x.openCards('notice').length], [0, 0]);

  const thread = x.chat();
  const request = await x.tell(thread, 'Where does Orla Quist work?');
  assert.ok(!request.includes('Beta Capital'), 'the model is not told');
  const cards = x.openCards('proposal');
  assert.equal(cards.length, 1);
  assert.match(
    lineOf(cards[0]),
    /^From something read on \d{4}-\d\d-\d\d: Orla Quist, works at: Beta Capital\. Keep\?$/,
  );
  await x.tell(thread, 'Where does Orla Quist work, then?');
  assert.equal(x.openCards('proposal').length, 1);
  assert.equal(x.labels.read(thread).labels.untrusted, false);

  // proposal.quiet: a month later the ones nobody wanted are gone, and the wanted one waits a month from its last use.
  await x.away(20 * DAY);
  await x.tell(x.chat(), 'Where does Orla Quist work?');
  await x.away(11 * DAY);
  const open = () =>
    x.store.readTx((r) =>
      r.prepare("SELECT target FROM proposals WHERE state = 'open' AND kind = 'fact'").all(),
    );
  assert.deepEqual(
    open().map((p) => (JSON.parse(String(p['target'])) as { subject: string }).subject),
    ['Orla Quist'],
  );
});

test('retention.clock: the detail of a recall is gone after 30 days, and what the owner said is not', async (t) => {
  const x = await memoryStart(t);
  x.writer = (said) => (said.includes('landlord') ? [item({ predicate: 'landlord', value: 'Mr Vane' })] : []);
  await x.tell(x.chat(), 'My landlord is Mr Vane.');
  await x.tell(x.chat(), 'Who is my landlord?');
  const count = (sql: string): number => x.count(`SELECT count(*) FROM ${sql}`);
  const left = () => ({
    recalls: count('recall_log'),
    ...{ facts: count('facts'), rounds: count("chunks WHERE kind = 'round'"), said: count('messages') },
  });
  const before = left();
  assert.equal(before.recalls, 2);
  for (const [days, recalls] of [
    [8, 2],
    [23, 0],
    [369, 0],
  ] as const) {
    await x.away(days * DAY);
    assert.deepEqual(left(), { ...before, recalls }, `${days} more days`);
    assert.ok(x.port('auditLog').verify().ok);
  }
  await x.tell(x.chat(), 'Who is my landlord?');
  assert.match(x.recalled(), /"Mr Vane"/);
});
test('retention.jump: a time of day that jumps takes nothing with it, until a day has really passed', async (t) => {
  const x = await memoryStart(t);
  const recalls = (): number => x.count('SELECT count(*) FROM recall_log');
  const ran = (): number => x.count("SELECT last_run_at FROM system_jobs WHERE name = 'memory-review'");
  await x.wait(DAY);
  await x.tell(x.chat(), 'Who is my landlord?');
  assert.equal(recalls(), 1);
  const start = x.clock.now();
  for (const restarts of [false, true]) {
    x.clock.set(31 * DAY);
    if (restarts) await x.crash();
    await x.wait(DAY / 2);
    // A run of the job, on a day that nobody lived through.
    assert.ok(ran() > start + 30 * DAY, 'the job ran');
    assert.equal(recalls(), 1, restarts ? 'after a start' : 'while it runs');
    x.clock.set(-31 * DAY);
    await x.crash();
    x.tx((tx) => tx.prepare("UPDATE system_jobs SET next_due_at = 0 WHERE name = 'memory-review'").run([]));
    await x.crash();
    await x.wait(DAY);
    assert.equal(recalls(), 1, 'and set right again');
  }
  // It stays there, so that is the day it is.
  x.clock.set(31 * DAY);
  await x.wait(DAY / 2);
  assert.equal(recalls(), 1);
  await x.wait(DAY);
  assert.equal(recalls(), 0);
});
test('capture.long_stop: what a stop left unread is read at the next start, however late that is', async (t) => {
  const x = await memoryStart(t);
  const rounds = (): number => x.count("SELECT count(*) FROM chunks WHERE kind = 'round'");
  // The daemon stops while the model still reads.
  x.writer = () => new Promise(() => undefined);
  await x.tell(x.chat(), 'I take ramipril, 5 mg');
  assert.deepEqual([x.rows(), rounds()], [[], 1]);
  x.tx((tx) => tx.prepare("DELETE FROM chunks WHERE kind = 'round'").run([]));
  x.writer = () => [item({ predicate: 'medication/ramipril', value: '5 mg', sensitive: true })];
  x.clock.set(8 * DAY);
  await x.crash();
  await x.wait(1);
  assert.deepEqual([x.rows().map((r) => r.value), rounds()], [['5 mg'], 1]);
});
test('capture.closed_space: nothing that waits in a closed space is given to a model before it is open (LC-35)', async (t) => {
  let isClosed = false;
  const gate = {
    ...{ name: 'gate', core: false, requires: [] },
    wire: () => registerSpaceGate('test', (space) => isClosed && space === 'work'),
  };
  const x = await memoryStart(t, { modules: [gate] });
  // One that was read once and is named by no row, and one that a stop left unread.
  await x.tell(x.chat(), 'We will meet Tomas Reyl at the pier');
  x.writer = () => new Promise(() => undefined);
  await x.tell(x.chat(), 'I take ramipril, 5 mg');
  const personal = x.chat({ space: 'personal' });
  await x.tell(personal, 'I drive a van');
  x.writer = (said) => [
    ...(said.includes('ramipril')
      ? [item({ predicate: 'medication/ramipril', value: '5 mg', sensitive: true })]
      : []),
    ...(said.includes('van') ? [item({ predicate: 'drives', value: 'a van' })] : []),
    ...(said.includes('Tomas')
      ? [item({ subject: 'Tomas Reyl', predicate: 'meeting', value: 'at the pier' })]
      : []),
  ];
  const before = x.passes.length;
  isClosed = true;
  await x.crash();
  await x.wait(1);
  await x.wait(16 * 60_000);
  const since = () => x.passes.slice(before).join('\n');
  assert.doesNotMatch(since(), /ramipril|Tomas/);
  assert.match(since(), /I drive a van/, 'the other space goes on');
  assert.deepEqual(
    x.rows().map((r) => r.value),
    ['a van'],
  );

  isClosed = false;
  spaceOpened();
  await x.wait(1);
  await x.wait(16 * 60_000);
  assert.deepEqual(
    x.rows().map((r) => r.value),
    ['a van', '5 mg', 'at the pier'],
  );
});
test('proposal.replace: what stands against a fact changes nothing until the owner says "replace"', async (t) => {
  const x = await memoryStart(t);
  x.writer = (said) =>
    said.includes('Fennel')
      ? [item({ subject: 'Orla Quist', predicate: 'works_at', value: 'Fennel Capital' })]
      : [];
  await x.tell(x.chat(), 'Orla Quist works at Fennel Capital.');
  const { id } = await x.port('memoryService').write({
    ...{ ...FACT, subject: 'Orla Quist', predicate: 'works_at', value: 'Beta Capital' },
    validFrom: x.clock.now(),
  });
  await x.tell(x.chat(), 'Where does Orla Quist work?');
  const [card] = x.openCards('proposal');
  assert.match(lineOf(card), /You said: Fennel Capital\. Replace\?$/);
  const resolve = (more: object) =>
    x.route('POST /proposals/{id}/resolve', { id }, { decision: 'accept', clientOpId: 'op', ...more });
  await assert.rejects(resolve({}), codeIs('conflict'));
  await assert.rejects(resolve({ editedText: 'Beta Capital, London' }), codeIs('conflict'));
  const now = () => x.rows('valid_to IS NULL').map((r) => [r.value, r.origin]);
  assert.deepEqual(now(), [['Fennel Capital', 'owner']]);
  await resolve({ confirmReplace: true });
  assert.deepEqual(now(), [['Beta Capital', 'owner']]);
  assert.equal(x.rows().length, 2, 'and the old one is history');
});

test('proposal.pair: a "replace" is for the fact on the card, and another one that holds by now is shown first', async (t) => {
  const x = await memoryStart(t);
  x.writer = (said) =>
    said.includes('Fennel')
      ? [item({ subject: 'Orla Quist', predicate: 'works_at', value: 'Fennel Capital' })]
      : [];
  await x.tell(x.chat(), 'Orla Quist works at Fennel Capital.');
  const now = () => x.rows('valid_to IS NULL').map((r) => [r.value, r.origin]);
  const correct = (text: string) =>
    x.route(
      'POST /memory/facts',
      {},
      {
        space: 'work',
        bot: 'primary',
        text,
        instead: x.rows('valid_to IS NULL')[0]?.id ?? '',
        clientOpId: text,
      },
    );
  const { id } = await x.port('memoryService').write({
    ...{ ...FACT, subject: 'Orla Quist', predicate: 'works_at', value: 'Beta Capital' },
    validFrom: x.clock.now(),
  });
  const asks = 'Where does Orla Quist work?';
  const thread = x.chat();
  await x.tell(thread, asks);
  assert.match(lineOf(x.openCards('proposal')[0]), /You said: Fennel Capital\. Replace\?$/);
  await correct('Cedar Works');
  const resolve = (of: string) =>
    x.route(
      'POST /proposals/{id}/resolve',
      { id: of },
      { decision: 'accept', confirmReplace: true, clientOpId: `op-${of}` },
    );
  await assert.rejects(resolve(id), codeIs('conflict'));
  assert.deepEqual(now(), [['Cedar Works', 'owner']]);
  await x.wait(1);
  // The card says the new pair, and nothing that comes late from the old one means it.
  const [card, ...more] = x.openCards('proposal');
  assert.equal(more.length, 0);
  assert.match(lineOf(card), /Beta Capital\. You said: Cedar Works\. Replace\?$/);
  assert.equal(card?.body['known'], 'Cedar Works', 'in words, beside the id');
  await assert.rejects(resolve(id), codeIs('conflict'));
  assert.deepEqual(now(), [['Cedar Works', 'owner']]);

  // A card that is made later says what holds then.
  await correct('Dill Partners');
  await x.tell(x.chat(), asks);
  const last = x.openCards('proposal').at(-1);
  assert.match(lineOf(last), /You said: Dill Partners\. Replace\?$/);
  assert.equal(x.count("SELECT count(*) FROM proposals WHERE state = 'open'"), 1);
  await resolve(last?.body['proposalId'] as string);
  assert.deepEqual(now(), [['Beta Capital', 'owner']]);
  assert.deepEqual(x.openCards('proposal'), []);
});

test('proposal.place: for another place it stands against a fact that its card did not show, and a new card does', async (t) => {
  const x = await memoryStart(t);
  x.writer = (said) =>
    said.includes('Fennel')
      ? [item({ subject: 'Orla Quist', predicate: 'works_at', value: 'Fennel Capital' })]
      : [];
  await x.tell(x.chat({ space: 'personal' }), 'Orla Quist works at Fennel Capital.');
  const { id } = await x.port('memoryService').write({
    ...{ ...FACT, subject: 'Orla Quist', predicate: 'works_at', value: 'Beta Capital' },
    validFrom: x.clock.now(),
  });
  await x.tell(x.chat(), 'Where does Orla Quist work?');
  const [first] = x.openCards('proposal');
  assert.match(lineOf(first), /Beta Capital\. Keep\?$/);
  assert.equal(first?.body['known'], undefined);
  const now = () => x.rows('valid_to IS NULL').map((r) => [r.value, r.origin]);
  const resolve = (of: string, more: object) =>
    x.route(
      'POST /proposals/{id}/resolve',
      { id: of },
      { decision: 'accept', clientOpId: `op-${of}`, ...more },
    );
  await assert.rejects(resolve(id, { scope: 'owner' }), codeIs('conflict'));
  assert.deepEqual(now(), [['Fennel Capital', 'owner']]);
  await x.wait(1);
  const [card, ...others] = x.openCards('proposal');
  assert.ok(card !== undefined && others.length === 0);
  assert.notEqual(card.body['proposalId'], id);
  assert.match(lineOf(card), /Beta Capital\. You said: Fennel Capital\. Replace\?$/);
  assert.equal(card.body['known'], 'Fennel Capital');
  await resolve(card.body['proposalId'] as string, { confirmReplace: true });
  assert.deepEqual(now(), [['Beta Capital', 'owner']]);
  assert.deepEqual(x.openCards('proposal'), []);
});

test('digest.by_code: a new session opens with what was decided, promised and exact, the same bytes each time', async (t) => {
  const x = await memoryStart(t);
  x.writer = (said) => [
    ...(said.includes('renew')
      ? [
          item({
            kind: 'decision',
            subject: 'lease renewal',
            predicate: 'decision',
            value: 'renew for two years',
            reason: 'moving costs more',
          }),
        ]
      : []),
    ...(said.includes('call')
      ? [item({ kind: 'promise', predicate: 'promise', value: 'call the joiner' })]
      : []),
    ...(said.includes('number')
      ? [item({ subject: 'the invoice', predicate: 'status', value: 'number AB-20417 is open' })]
      : []),
    ...(said.includes('grey')
      ? [item({ subject: 'Orla Quist', predicate: 'status', value: 'wears grey today' })]
      : []),
    ...(said.includes('called')
      ? [
          item({
            kind: 'promise',
            stance: 'done',
            updates: /\[(fct_\w+)\] promise/.exec(said)?.[1] ?? null,
            span: 'called the joiner',
          }),
        ]
      : []),
  ];
  const thread = x.chat();
  await x.tell(thread, 'We renew for two years because moving costs more.');
  await x.tell(thread, 'I will call the joiner.');
  await x.tell(thread, 'The invoice number AB-20417 is open.');
  await x.tell(thread, 'Orla Quist wears grey today.');
  const service = x.port('memoryService');
  const { text, labels } = await service.kept(thread);
  assert.match(
    text,
    /^- \[fct_\w+\] promise .*"call the joiner".*\n- \[fct_\w+\] decision .*"renew for two years" \| because "moving costs more".*\n- \[fct_\w+\] the invoice .*AB-20417/,
  );
  assert.ok(!text.includes('grey'));
  assert.deepEqual(labels.privateSources, ['memory:work']);
  await x.crash();
  assert.equal((await x.port('memoryService').kept(thread)).text, text);
  const [promise] = x.rows("kind = 'promise'");
  await x.port('memoryService').forget([promise?.id ?? ''], 'off');
  assert.ok(!(await x.port('memoryService').kept(thread)).text.includes('joiner'));
  assert.equal((await x.port('memoryService').kept(x.chat())).text, '');
});

test('digest.opening: with the labels of what is in it, within its size, and nothing in it that was forgotten', async (t) => {
  const x = await memoryStart(t);
  const thread = x.chat();
  x.writer = (said) =>
    [...said.matchAll(/flag (\d+) gets shade (\d+)/g)].map(([, n, shade]) =>
      item({ kind: 'decision', subject: `flag ${n}`, predicate: 'decision', value: `gets shade ${shade}` }),
    );
  for (let i = 0; i < 45; i += 5)
    await x.tell(thread, [0, 1, 2, 3, 4].map((k) => `The flag ${i + k} gets shade ${i + k}.`).join(' '));
  const service = x.port('memoryService');
  const before = await service.kept(thread);
  assert.equal(before.text.split('\n').length, 40, 'the newest forty');
  assert.ok(before.text.includes('shade 44') && !before.text.includes('shade 4"'));
  assert.deepEqual([before.labels.untrusted, before.labels.privateSources], [false, ['memory:work']]);

  // What the owner accepted from a page is in it, with the label of the page.
  const { id } = await service.write({
    ...{ ...FACT, scope: `thread:${thread}`, kind: 'decision', validFrom: x.clock.now() },
    ...{ subject: 'the mast', predicate: 'decision', value: 'order it from Brack' },
  });
  assert.ok(!(await service.kept(thread)).text.includes('Brack'));
  await x.route('POST /proposals/{id}/resolve', { id }, { decision: 'accept', clientOpId: 'op' });
  await service.forget([x.rows("value = 'gets shade 44'")[0]?.id ?? ''], 'off');
  const after = await service.kept(thread);
  assert.ok(after.text.includes('Brack') && !after.text.includes('shade 44'));
  assert.equal(after.labels.untrusted, true);

  // Thirty-one minutes later, and with no model that answers a pass, the turn has it at once.
  x.writer = () => new Error('there is no provider');
  await x.wait(31 * 60_000);
  assert.match(await x.tell(thread, 'Where were we?'), /shade 43/);
});

test('memory.private_gate: no provider that may learn from it reads what is private, and code keeps what it can', async (t) => {
  const x = await memoryStart(t);
  for (const trains of ['yes', 'unknown'] as const) {
    x.allow('work', 'fake', { main: 'primary', background: 'background' }, { trains });
    const passes = x.passes.length;
    const thread = x.chat({ labels: { private: true, privateSources: ['mail:box'], spaces: ['work'] } });
    x.script.add({ events: [{ text: 'Fine.' }, { stop: 'end' }] });
    const run = x.say(thread, `Remember that Orla Quist likes the ${trains} table.`);
    await x.settled(run);
    await x.wait(20 * 60_000);
    assert.equal(x.passes.length, passes, trains);
    assert.equal(x.rows().at(-1)?.value, `Orla Quist likes the ${trains} table.`);
  }
  assert.match(JSON.stringify(x.events('health.changed')), /nothing reads what you say/);
});
