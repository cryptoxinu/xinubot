import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { sam } from '../support/fake-auth/profiles.ts';
import { json } from '../support/fake-mail/box.ts';
import { type MailDaemon, mailDaemon, mayConnect, signIn } from '../support/mail-daemon.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const call = (name: string, args: JsonObject): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});
const mail = (operation: string, args: JsonObject): Turn =>
  call('tool_call', { op: 'call', name: 'mail', operation, args });
const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });

/** Turns that are made when they are due, for the id of an account is known only then. */
async function played(t: TestContext): Promise<MailDaemon & { next: (() => Turn)[] }> {
  const next: (() => Turn)[] = [];
  const x = await mailDaemon(t, () => next.shift()?.());
  return { ...x, next };
}

for (const change of [
  { add: ['Later'], remove: ['Old'] },
  { add: [], remove: ['Work', 'old'] },
])
  test(`daemon.mail_label: Gmail omits Old before removing ${change.remove.join(' and ')}`, async (t) => {
    const x = await played(t);
    const { d, mails, next } = x;
    const box = mails.box(sam);
    const m = box.put({ labels: ['Work', 'Old'] });
    const { mail: account } = await x.connect('google', sam);
    await signIn(d, x.auth.google, sam, account, { use: 'read_write' });
    const ref = { account, threadId: m.thread, messageId: m.id };
    // The message still has both labels. Only the directory used to prepare the write omits Old.
    const inFlight = (): boolean => d.rows("SELECT 1 FROM actions WHERE state = 'dispatched'").length > 0;
    let directories = 0;
    mails.before = ({ method, path }) => {
      if (method === 'GET' && path === '/labels' && inFlight()) {
        if (++directories === 2) {
          const later = json({ labels: [{ id: 'Label_1', name: 'Work', type: 'user' }] });
          mails.refuse(later, { when: /^\/labels$/ });
        }
      }
      return Promise.resolve();
    };
    next.push(
      () => mail('label', { ref, ...change }),
      () => says('I could not change the labels.'),
    );
    await d.ask(await d.thread(), 'Change the labels on the offer.');
    assert.equal(directories, 2);
    const actions = d.rows('SELECT state, receipt_level FROM actions').map((a) => Object.values(a));
    const writes = mails.writes().map((a) => a.path);
    const original = ['Work', 'Old'];
    assert.deepEqual([actions, writes, m.labels, box.labels], [[['failed', null]], [], original, original]);
  });

async function gmailLabels(t: TestContext) {
  const x = await played(t);
  const { d, mails, next } = x;
  const box = mails.box(sam);
  const m = box.put({ labels: ['Work', 'Old'] });
  box.put({ labels: ['Later', 'Other'] });
  const { mail: account } = await x.connect('google', sam);
  await signIn(d, x.auth.google, sam, account, { use: 'read_write' });
  const ref = { account, threadId: m.thread, messageId: m.id };
  const ask = async (add: string[], remove: string[]) => {
    next.push(
      () => mail('label', { ref, add, remove }),
      () => says('I checked the labels.'),
    );
    return d.ask(await d.thread(), 'Change the labels on the offer.');
  };
  const state = () => d.rows('SELECT state, receipt_level FROM actions').map((a) => Object.values(a));
  return { d, mails, m, box, ask, state, web: x.web };
}

const userLabel = (id: number, name?: string): JsonObject => ({
  id: `Label_${id}`,
  type: 'user',
  ...(name === undefined ? {} : { name }),
});
const work = userLabel(1, 'Work');
const old = userLabel(2, 'Old');
const later = userLabel(3, 'Later');

for (const [reason, at, labels, add, remove] of [
  ['attached Work changes id before adding New', 2, [userLabel(5, 'Work'), old], ['work', 'New'], []],
  ['absent Later changes id before adding New', 2, [work, old, userLabel(5, 'Later')], ['New'], ['Later']],
  [
    'Work changes id before dispatch',
    1,
    [userLabel(1, 'Other'), old, userLabel(4, 'Work')],
    ['Work', 'New'],
    [],
  ],
  ['Old takes the id of Work', 2, [userLabel(1, 'Old')], ['New'], ['old']],
  ['Old changes id', 2, [work, userLabel(5, 'Old')], [], ['Old']],
  ['Later takes the id of Work', 2, [userLabel(1, 'Later'), old], ['Later'], []],
  ['Later changes id', 2, [work, old, userLabel(4, 'Later')], ['New', 'Later'], []],
  ['Old has two ids', 2, [work, userLabel(4, 'old'), old], [], ['Old']],
  ['Old has two names', 1, [work, old, userLabel(2, 'Other')], [], ['Old']],
  ['Later loses its name', 2, [work, old, userLabel(3)], ['Later'], []],
  ['Old has no name', 1, [work, userLabel(2)], [], ['Old']],
  ['Old has a blank name', 1, [work, userLabel(2, '  ')], [], ['Old']],
  ['Old is unnamed before adding Later', 1, [work, userLabel(2, ''), later], ['Later'], []],
] satisfies [string, number, JsonObject[], string[], string[]][])
  test(`daemon.mail_label: Gmail writes nothing when ${reason}`, async (t) => {
    const { d, mails, m, box, ask, state } = await gmailLabels(t);
    const inFlight = (): boolean => d.rows("SELECT 1 FROM actions WHERE state = 'dispatched'").length > 0;
    let directories = 0;
    mails.before = ({ method, path }) => {
      if (method === 'GET' && path === '/labels' && inFlight()) {
        if (++directories === at) mails.refuse(json({ labels }), { when: /^\/labels$/ });
      }
      return Promise.resolve();
    };
    await ask(add, remove);
    assert.equal(directories, at);
    const writes = mails.writes().map((a) => a.path);
    assert.deepEqual(writes, []);
    assert.deepEqual(state(), [['failed', null]]);
    assert.deepEqual(m.labels, ['Work', 'Old']);
    assert.deepEqual(box.labels, ['Work', 'Old', 'Later', 'Other']);
  });

for (const [reason, reply, add] of [
  ['another name', userLabel(5, 'Else'), ['New']],
  ['no name', userLabel(5), ['New']],
  ['a blank id', { name: 'New', id: '  ' }, ['New']],
  ['an existing id', userLabel(4, 'New'), ['New']],
  ['a system id', { name: 'New', id: 'INBOX' }, ['New']],
  ['the first creation again', userLabel(5, 'Next'), ['New', 'Next']],
] satisfies [string, JsonObject, string[]][])
  test(`daemon.mail_label: Gmail stops when creation returns ${reason}`, async (t) => {
    const { mails, ask, state, m } = await gmailLabels(t);
    mails.before = ({ method, path }) => {
      if (method === 'POST' && path === '/labels' && mails.writes().length === add.length)
        mails.refuse(json(reply));
      return Promise.resolve();
    };
    await ask(add, []);
    assert.deepEqual(
      mails.writes().map((w) => w.path),
      add.map(() => '/labels'),
    );
    assert.deepEqual(state(), [['failed', null]]);
    assert.deepEqual(m.labels, ['Work', 'Old']);
  });

for (const change of ['remove', 'add', 'create'] as const)
  test(`daemon.mail_label: Gmail remembers the requested id across restart for ${change}`, async (t) => {
    const { d, mails, m, box, ask, state, web } = await gmailLabels(t);
    const name = change === 'remove' ? 'Old' : change === 'add' ? 'Later' : 'New';
    mails.before = ({ path }) => {
      if (path.endsWith('/modify')) mails.refuse({ status: 202, body: '' });
      if (path === '/labels' && mails.writes().some((w) => w.path.endsWith('/modify'))) d.later(31_000);
      return Promise.resolve();
    };
    const run = change === 'remove' ? await ask([], [name]) : await ask([name], []);
    assert.equal(run, 'outcome_unknown');
    assert.deepEqual(state(), [['unconfirmed', null]]);
    const [row] = d.rows('SELECT id FROM actions');
    const writes = mails.writes();
    const modify = `/messages/${m.id}/modify`;
    assert.deepEqual(
      writes.map((w) => w.path),
      change === 'create' ? ['/labels', modify] : [modify],
    );
    await d.stop();
    mails.before = () => Promise.resolve();
    // The fake numbers labels by position. Old's original id stays on the message under a new name.
    const index = box.labels.indexOf(name);
    assert.ok(index >= 0);
    box.labels[index] = 'Renamed';
    box.labels.push(name);
    m.labels = change === 'remove' ? ['Work', 'Renamed'] : ['Work', 'Old', name];
    const next = await wholeDaemon(t, [], {
      again: { root: d.root, secrets: Object.fromEntries(d.mac.secrets), mac: d.mac },
      web,
      rules: mayConnect,
    });
    assert.equal(await next.host.need('mail'), 'ready');
    const reconcile = () => next.host.port('effects').reconcile(String(row?.['id']));
    assert.equal((await reconcile()).state, 'unconfirmed');
    assert.deepEqual(mails.writes(), writes);
    box.labels.pop();
    box.labels[index] = name;
    if (change === 'remove') m.labels = ['Work'];
    assert.equal((await reconcile()).state, 'confirmed');
    assert.deepEqual(mails.writes(), writes);
  });

for (const provider of ['google', 'microsoft'] as const)
  test(`daemon.mail_label: Later appears while adding New at ${provider}`, async (t) => {
    const x = await played(t);
    const { d, mails, next } = x;
    const box = mails.box(sam);
    const m = box.put();
    const { mail: account } = await x.connect(provider, sam);
    await signIn(d, x.auth[provider], sam, account, { use: 'read_write' });
    const ref = { account, threadId: m.thread, messageId: m.id };
    const path = `/messages/${m.id}`;
    mails.before = (one) => {
      if (one.path === `${path}/modify`) {
        // Another client creates and attaches Later after Gmail assigned New its id.
        box.labels.push('Later');
        m.labels.push('Later');
      } else if (one.method === 'PATCH') {
        m.labels = ['Later', 'New'];
        mails.refuse(json({ id: m.id, categories: m.labels }));
      } else if (one.path === path && mails.writes().length > 0) d.later(31_000);
      return Promise.resolve();
    };
    next.push(
      () => mail('label', { ref, add: ['New'], remove: ['Later'] }),
      () => says('I checked the labels.'),
    );
    const run = await d.ask(await d.thread(), 'Add New and remove Later.');
    assert.deepEqual(m.labels, ['Later', 'New']);
    assert.equal(run, 'outcome_unknown');
    const [row] = d.rows('SELECT id, state, receipt_level FROM actions');
    assert.deepEqual([row?.['state'], row?.['receipt_level']], ['unconfirmed', null]);
    const writes = mails.writes();
    assert.deepEqual(
      writes.map((w) => w.path),
      provider === 'google' ? ['/labels', `${path}/modify`] : [path],
    );
    mails.before = () => Promise.resolve();
    const reconcile = () => d.host.port('effects').reconcile(String(row?.['id']));
    assert.equal((await reconcile()).state, 'unconfirmed');
    m.labels = ['New'];
    if (provider === 'google') box.labels.pop();
    assert.equal((await reconcile()).state, 'confirmed');
    assert.deepEqual(mails.writes(), writes);
  });

test('daemon.mail_label: Gmail checks that a missing label stayed absent after a write', async (t) => {
  const { d, mails, ask, state } = await gmailLabels(t);
  assert.equal(await ask(['New'], ['Never']), 'succeeded');
  assert.deepEqual(state(), [['confirmed', 'read_back']]);
  assert.equal(d.rows('SELECT state_reason FROM actions')[0]?.['state_reason'], 'lookup');
  assert.equal(mails.writes().length, 2);
});

test('daemon.mail_label: Gmail needs both Work and New in the modify reply', async (t) => {
  const { d, mails, ask, state, m } = await gmailLabels(t);
  mails.before = ({ path }) => {
    if (path.endsWith('/modify')) mails.refuse(json({ id: m.id, labelIds: ['Label_5'] }));
    if (path === '/labels' && mails.writes().length === 2) d.later(31_000);
    return Promise.resolve();
  };
  assert.equal(await ask(['Work', 'New'], []), 'outcome_unknown');
  assert.deepEqual(state(), [['unconfirmed', null]]);
  assert.equal(mails.writes().length, 2);
});

test('daemon.mail_label: Gmail leaves an older name-only action open', async (t) => {
  const { d, mails, ask, m } = await gmailLabels(t);
  mails.before = ({ path }) => {
    if (path.endsWith('/modify')) mails.refuse({ status: 202, body: '' });
    if (path === '/labels' && mails.writes().length > 0) d.later(31_000);
    return Promise.resolve();
  };
  assert.equal(await ask([], ['Old']), 'outcome_unknown');
  const [row] = d.rows('SELECT id FROM actions');
  const id = String(row?.['id']);
  d.store.tx((tx) => {
    tx.prepare("UPDATE actions SET target = json_remove(target, '$.gmailLabelIds') WHERE id = ?").run([id]);
  });
  mails.before = () => Promise.resolve();
  m.labels = ['Work'];
  assert.equal((await d.host.port('effects').reconcile(id)).state, 'unconfirmed');
  assert.equal(mails.writes().length, 1);
});

test('daemon.mail_label: Gmail confirms a known no-op without writing', async (t) => {
  const { mails, m, ask, state } = await gmailLabels(t);
  assert.equal(await ask(['work'], ['Later', 'Never']), 'succeeded');
  assert.deepEqual(state(), [['confirmed', 'read_back']]);
  assert.deepEqual(mails.writes(), []);
  assert.deepEqual(m.labels, ['Work', 'Old']);
});

for (const [reason, name] of [
  ['missing', undefined],
  ['blank', '  '],
] as const)
  test(`daemon.mail_label: Gmail keeps a removal open with a ${reason} name`, async (t) => {
    const { d, mails, m, ask, state } = await gmailLabels(t);
    mails.before = ({ method, path }) => {
      if (method !== 'GET') mails.refuse({ status: 202, body: '' });
      else if (path === '/labels' && mails.writes().length > 0) {
        d.later(31_000);
        mails.refuse(json({ labels: [work, userLabel(2, name)] }), { when: /^\/labels$/ });
      }
      return Promise.resolve();
    };
    assert.equal(await ask([], ['Old']), 'outcome_unknown');
    const [row] = d.rows('SELECT id FROM actions');
    const reconcile = () => d.host.port('effects').reconcile(String(row?.['id']));
    assert.equal((await reconcile()).state, 'unconfirmed');
    assert.deepEqual(state(), [['unconfirmed', null]]);
    assert.deepEqual(m.labels, ['Work', 'Old']);
    mails.before = () => Promise.resolve();
    assert.equal((await reconcile()).state, 'unconfirmed');
    m.labels = ['Work'];
    assert.equal((await reconcile()).state, 'confirmed');
    assert.deepEqual(state(), [['confirmed', 'read_back']]);
    assert.equal(mails.writes().length, 1);
  });
