import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ProposalRecord } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { Visibility, frameFor } from '../../src/gateway/private.ts';
import { Files } from '../../src/gateway/files.ts';
import { textOf } from '../../src/bots/import/registry.ts';
import { itemsInForce } from '../../src/policy/signed-items.ts';
import { eventRow } from '../../src/store/index.ts';
import { type BotsTest, botsStart } from '../support/bots-start.ts';
import { rest } from '../support/engine-start.ts';
import { newSigner } from '../support/signer.ts';

const withClient = (t: Parameters<typeof botsStart>[0]): Promise<BotsTest> =>
  botsStart(t, (h) =>
    h.provide('presence', {
      active: () => [{ deviceId: 'dev', canApprove: true, since: 0 }],
      connected: () => true,
    }),
  );
const look = async (b: BotsTest): Promise<void> => {
  await b.clock.advance(61_000);
  await rest();
};
interface Card {
  thread: string;
  space: string;
  labels: { spaces: string[]; untrusted: boolean };
  diff: string;
}
/** The open cards of a proposal, and the thread and the space that each stands in. */
const cardsOf = (b: BotsTest, id: string): Card[] =>
  b.read((r) =>
    r
      .prepare(
        `SELECT c.thread_id, t.space, c.labels, c.body FROM cards c JOIN threads t ON t.id = c.thread_id
         WHERE c.kind = 'proposal' AND c.state = 'open' AND json_extract(c.body, '$.proposalId') = ?`,
      )
      .all([id])
      .map((c) => ({
        ...{ thread: String(c['thread_id']), space: String(c['space']) },
        labels: JSON.parse(String(c['labels'])) as Card['labels'],
        diff: (JSON.parse(String(c['body'])) as { diff: string }).diff,
      })),
  );
const badge = (b: BotsTest, deviceId = b.phone.deviceId) => b.f.store?.inbox(deviceId);

test('proposal.wanted: only a device that sees every chat gets the count, from the queue', async (t) => {
  const b = await withClient(t);
  const hidden = b.thread('work');
  b.tx((x) => x.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([b.phone.deviceId, hidden]));
  const source = { bot: 'ada', reason: 'Asked before', wantedCount: 99 };
  const ask = () =>
    b.tx((x) =>
      b.port('proposals').queue(x, {
        kind: 'soul',
        target: 'bots/ada/SOUL.md',
        diff: '+ Be brief.',
        origin: 'agent',
        source,
        change: { text: 'Be brief.' },
        tainted: false,
      }),
    );
  const id = ask();
  assert.equal(ask(), id);
  const listed = async (device: typeof b.phone) => {
    const c = b.context(device);
    const { proposals } = await b.route<{ proposals: ProposalRecord[] }>('GET /proposals', {}, c);
    return proposals.find((p) => p.id === id)?.source;
  };
  assert.deepEqual(await listed(b.phone), { ...source, wantedCount: 1 });
  assert.deepEqual(await listed(newSigner(b.newId('dev'))), { bot: 'ada', reason: 'Asked before' });
  assert.deepEqual(b.proposals().find((p) => p.id === id)?.source, source);
});

test('proposal.private: what a private chat asked for is told to its own device alone', async (t) => {
  const b = await withClient(t);
  await b.made('ada');
  const thread = b.thread('work', 'ada');
  b.tx((x) => x.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([b.phone.deviceId, thread]));
  const w = await b.atWork({ thread });
  const edit = { bot: 'ada', path: 'SOUL.md', newText: 'Ada is brief.\n', reason: 'You said so' };
  const { proposalId } = await b.admin(w, 'propose_edit', {
    ...edit,
    baseCommit: b.commitOf('bots/ada/SOUL.md'),
  });
  const other = newSigner(b.newId('dev'));
  const seenBy = async (s: typeof other) => {
    const c = b.context(s);
    const { proposals } = await b.route<{ proposals: ProposalRecord[] }>('GET /proposals', {}, c);
    const { pending } = await b.route<{ pending: { id: string }[] }>(
      'GET /bots/{slug}',
      { params: { slug: 'ada' } },
      c,
    );
    const store = b.f.store;
    assert.ok(store !== undefined && store !== null);
    const frames = b.read((r) => {
      const v = new Visibility(r, s.deviceId);
      return r
        .prepare('SELECT * FROM events ORDER BY seq')
        .all()
        .map(eventRow)
        .filter((e) => JSON.stringify(e.payload).includes(proposalId))
        .map((e) => (frameFor(e, v, store, s.deviceId) as { type: string }).type);
    });
    return {
      listed: proposals.some((p) => p.id === proposalId),
      pending: pending.some((p) => p.id === proposalId),
      told: frames.filter((type) => type !== 'withheld'),
    };
  };
  assert.deepEqual(await seenBy(other), { listed: false, pending: false, told: [] });
  assert.deepEqual(await seenBy(b.phone), {
    ...{ listed: true, pending: true },
    told: ['proposal.created', 'card.created'],
  });
  assert.equal(badge(b, other.deviceId)?.counts['proposal'], undefined);
  assert.equal(badge(b, b.phone.deviceId)?.counts['proposal'], 1);
});

test('proposal.space: a text of one space is shown in a chat of that space, or in none', async (t) => {
  const b = await withClient(t);
  await b.made('ada', { spaces: ['work', 'personal'] });
  const work = b.thread('work');
  const path = 'bots/ada/memory/personal/MEMORY.md';

  await t.test('without such a chat it waits in the list, and the badge counts it', async () => {
    b.write(path, 'The canary sings at home.\n');
    await look(b);
    const [p] = b.proposals('home_edit');
    assert.equal(p?.target, path);
    assert.deepEqual(cardsOf(b, p.id), []);
    assert.equal(badge(b)?.counts['proposal'], 1);
    const last = b.events('inbox.changed').at(-1);
    assert.deepEqual(last?.['counts'], badge(b)?.counts);
    await b.accept(p.id, { plain: true });
    assert.equal(badge(b)?.counts['proposal'], undefined);
    assert.deepEqual(b.events('inbox.changed').at(-1)?.['counts'], {});
  });

  const home = b.thread('personal');
  const cases: [string, string, string, string][] = [
    ['a memory', path, 'The canary sings at dawn.\n', home],
    ['a note', 'bots/ada/notes/bird.md', '---\nspace: personal\n---\nSeed is short.\n', home],
    ['a note of a space', 'spaces/personal/notes/bird.md', 'Seed is short.\n', home],
    ['a memory of work', 'bots/ada/memory/work/MEMORY.md', 'The report is due.\n', work],
  ];
  for (const [what, file, text, thread] of cases)
    await t.test(what, async () => {
      b.write(file, text);
      await look(b);
      const p = b.proposals('home_edit').find((x) => x.target === file);
      const [card, ...more] = cardsOf(b, p?.id ?? '');
      assert.deepEqual([card?.thread, card?.labels.spaces, more], [thread, [card?.space], []]);
      await b.reject(p?.id ?? '');
    });

  await t.test('a bot from a file, whose memory goes to its first space', async () => {
    const recipe = { memory: { core: 'The canary sings at home.\n', notes: [] } };
    const bring = async (slug: string, spaces: string[]) => {
      const { report } = await b.bring({ ...RECIPE_OF, ...recipe }, slug, spaces);
      return cardsOf(b, report.proposalId).map((c) => c.thread);
    };
    assert.deepEqual(await bring('ben', ['personal', 'work']), [home]);
    assert.deepEqual(await bring('cleo', ['work', 'personal']), [work]);
  });
});

const RECIPE_OF = {
  schemaVersion: 1,
  profile: { name: 'Ben', soul: 'Ben keeps the bird book.\n' },
  ...{ skills: [], automations: [], plugins: [], gettingStarted: '' },
};

test('proposal.large: a long text is a file of its own, and what is signed names it', async (t) => {
  const b = await withClient(t);
  const thread = b.thread('work');
  const notes = Array.from({ length: 5 }, (_, i) => ({
    ...{ name: `n${i}`, text: `${`Line of note ${i} with some words.\n`.repeat(7000)}` },
  }));
  const recipe = { ...RECIPE_OF, memory: { core: '', notes } };
  assert.ok(JSON.stringify(recipe).length > 1_125_282);
  const { state, report } = await b.bring(recipe, 'ben', ['work']);
  assert.equal(state, 'ready', JSON.stringify(report));
  const p = b.proposals('recipe').find((x) => x.id === report.proposalId);
  assert.ok(p?.diffBlob !== undefined);
  assert.ok(p.diff.length < 5000, `${p.diff.length}`);
  assert.match(p.diff, /^A new bot: ben\n/);
  assert.match(p.diff, /bots\/ben\/notes\/n4\.md/);
  assert.ok(p.diff.includes(p.diffBlob), 'the signature is over the name of the file too');
  for (const e of b.events('proposal.created')) assert.ok(JSON.stringify(e).length < 20_000);
  assert.equal(cardsOf(b, p.id)[0]?.thread, thread);

  const whole = await textOf(b.port('blobs'), p.diffBlob);
  assert.equal(sha256Hex(whole), p.diffBlob);
  assert.ok(whole.includes('+Line of note 4 with some words.\n'));
  const store = b.f.store;
  assert.ok(store !== undefined && store !== null);
  const held = (deviceId: string) =>
    b.read((r) => new Files({ store, r, deviceId, now: b.clock.now() }).held(p.diffBlob ?? ''));
  assert.notEqual(held(b.phone.deviceId), null);

  await b.accept(p.id);
  assert.equal(b.text('bots/ben/notes/n4.md')?.endsWith(notes[4]?.text ?? '-'), true);
  const items = b.read((r) => itemsInForce(r, 'bot_permission')).filter((i) => i.key.startsWith('ben.'));
  assert.deepEqual(
    items.map((i) => i.trust),
    ['in_force', 'in_force'],
  );

  // Taken or not, the file has gone with the last one who held it: the proposal keeps it for the history.
  const long = `${'An edit of a whole note.\n'.repeat(8000)}`;
  b.write('bots/ben/notes/n0.md', `---\nspace: work\n---\n${long}`);
  await look(b);
  const [edit] = b.proposals('home_edit');
  assert.ok(edit?.diffBlob !== undefined && edit.diff.length < 1000, JSON.stringify(edit)?.slice(0, 500));
  await b.accept(edit.id, { plain: true });
  assert.ok(b.text('bots/ben/notes/n0.md')?.endsWith(long));
});

test('proposal.private_same: a wish in a private chat does not swallow that of another chat', async (t) => {
  const b = await withClient(t);
  await b.made('ada', { spaces: ['work', 'personal'] });
  const ask = async (thread: string): Promise<string> => {
    const w = await b.atWork({ thread });
    const args = { bot: 'ada', path: 'SOUL.md', newText: 'Ada is brief.\n', reason: 'You said so' };
    const said = await b.admin(w, 'propose_edit', { ...args, baseCommit: b.commitOf('bots/ada/SOUL.md') });
    await w.end();
    return said.proposalId;
  };
  const hidden = b.thread('work', 'ada');
  b.tx((x) => x.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([b.phone.deviceId, hidden]));
  const first = await ask(hidden);
  const open = await ask(b.thread('work', 'ada'));
  assert.notEqual(open, first);
  assert.equal(await ask(hidden), first);
  assert.equal(cardsOf(b, open).length, 1);
  assert.equal(await ask(b.thread('work', 'ada')), open, 'what every chat of the space sees is asked once');
  assert.notEqual(await ask(b.thread('personal', 'ada')), open);
  // A no in the private chat says nothing in the open one.
  await b.reject(first);
  assert.equal(await ask(b.thread('work', 'ada')), open);
});

test('proposal.not_yours_yet: a device that the owner is still asked about accepts none, and may put one away', async (t) => {
  const b = await withClient(t);
  await b.made('ada', { spaces: ['work'] });
  const w = await b.atWork({ thread: b.thread('work', 'ada') });
  const args = { bot: 'ada', path: 'SOUL.md', newText: 'Ada is brief.\n', reason: 'You said so' };
  const { proposalId } = await b.admin(w, 'propose_edit', {
    ...{ ...args, baseCommit: b.commitOf('bots/ada/SOUL.md') },
  });
  b.tx((x) =>
    x
      .prepare("UPDATE devices SET let_in_by = 'dev_other', vouched_at = NULL WHERE id = ?")
      .run([b.phone.deviceId]),
  );
  for (const plain of [{ plain: true as const }, {}])
    await assert.rejects(b.accept(proposalId, plain), { code: 'policy_blocked', message: /is yours/ });
  assert.equal(cardsOf(b, proposalId).length, 1);
  await b.reject(proposalId);
  assert.equal(cardsOf(b, proposalId).length, 0);
});

test('proposal.line_space: a line and a name of the other space stand in no chat of this one', async (t) => {
  const b = await withClient(t);
  await b.made('ada', { spaces: ['work', 'personal'] });
  const work = b.thread('work');
  const path = 'bots/ada/corrections.md';
  b.write(path, '- [personal] The canary sings.\n');
  await look(b);
  const [first] = b.proposals('home_edit');
  assert.deepEqual([first?.target, cardsOf(b, first?.id ?? '')], [path, []]);
  const home = b.thread('personal');
  await b.reject(first?.id ?? '');
  b.write(path, '- [personal] The canary sleeps.\n');
  await look(b);
  const [second] = b.proposals('home_edit');
  const [card, ...more] = cardsOf(b, second?.id ?? '');
  assert.deepEqual([card?.thread, card?.labels.spaces, more], [home, ['personal'], []]);
  b.write(path, '- [work] The report is due.\n');
  await look(b);
  const [third] = b.proposals('home_edit');
  assert.deepEqual(
    cardsOf(b, third?.id ?? '').map((c) => c.thread),
    [work],
  );
});

test('home.notice_space: a file that cannot be used is named in a chat of its space alone', async (t) => {
  const b = await withClient(t);
  await b.made('ada', { spaces: ['work', 'personal'] });
  const work = b.thread('work');
  const notices = () =>
    b.read((r) =>
      r
        .prepare(
          "SELECT thread_id, body, labels FROM cards WHERE kind = 'notice' AND state = 'open' ORDER BY id",
        )
        .all()
        .filter((c) => String(c['body']).includes('home_unusable'))
        .map((c) => ({
          thread: String(c['thread_id']),
          text: (JSON.parse(String(c['body'])) as { text: string }).text,
          spaces: (JSON.parse(String(c['labels'])) as Card['labels']).spaces,
        })),
    );
  b.write('bots/ada/memory/personal/MEMORY.md', 'x'.repeat(500_000));
  await look(b);
  const [only, ...others] = notices();
  assert.deepEqual([only?.thread, only?.spaces, others], [work, [], []]);
  assert.match(only?.text ?? '', /^Something of another space was changed on the disk/);
  assert.ok(!only?.text.includes('personal'));

  const home = b.thread('personal');
  await look(b);
  const there = notices().find((n) => n.thread === home);
  assert.match(there?.text ?? '', /bots\/ada\/memory\/personal\/MEMORY\.md/);
  assert.deepEqual(there?.spaces, ['personal']);
  assert.ok(notices().every((n) => n.thread === home || !n.text.includes('MEMORY')));
});
