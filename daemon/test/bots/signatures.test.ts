import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AutomationRef, Json } from '@xinu/proto';
import { noticeThread } from '../../src/engine/health.ts';
import { loosenedBy } from '../../src/policy/loosens.ts';
import { brokenItems } from '../../src/policy/signed-items.ts';
import { type BotsTest, botsStart } from '../support/bots-start.ts';
import { LeaseLost } from '../../src/engine/types.ts';
import { rest } from '../support/engine-start.ts';
import { newSigner } from '../support/signer.ts';
import { codeIs } from '../support/temp-store.ts';

const botOf = (b: BotsTest, slug: string) => {
  const found = b.read((r) => b.port('roster').find(r, slug));
  assert.ok(found !== null);
  return { state: found.state, ...found.rights };
};
const primaries = (b: BotsTest): string[] =>
  b.read((r) =>
    b
      .port('roster')
      .all(r)
      .filter((x) => x.rights.primary)
      .map((x) => x.slug),
  );
const lastChange = (b: BotsTest, path: string): Json =>
  b.read((r) => b.port('homeRepo').lastChange(r, path))?.changeId ?? '';
const undo = (b: BotsTest, commit: Json) =>
  b.route<{ commit?: string; pendingId?: string }>('POST /home/revert', {
    body: { commit, clientOpId: 'op' },
  });
/** What a restore leaves: the rows as they were, and no key and no epoch that made them. */
const restore = async (b: BotsTest): Promise<void> => {
  await b.crash((db) => {
    db.exec("UPDATE meta SET value = '7' WHERE key = 'epoch'; UPDATE approval_keys SET state = 'retired'");
  });
  b.phone = b.device('the new phone');
};

test('bot.restore: nothing that the old signatures gave counts, and one signature gives it back', async (t) => {
  const b = await botsStart(t);
  await b.made('ada', { spaces: ['work', 'personal'] });
  await b.made('ben');
  await b.right('ada.mode', 'run_everything');
  await b.right('ada.primary', true);
  await b.right('primary.tools.allow', ['fixture_send']);
  const [ada, ben] = [botOf(b, 'ada'), botOf(b, 'ben')];
  assert.deepEqual([ada.state, ada.primary, ada.mode], ['active', true, 'run_everything']);

  await restore(b);
  const nothing = {
    state: 'invalid',
    spaces: [],
    primary: false,
    mode: 'ask',
    allow: [],
    pinned: [],
    peers: [],
  };
  assert.deepEqual([botOf(b, 'ada'), botOf(b, 'ben')], [nothing, nothing]);
  const first = botOf(b, 'primary');
  assert.deepEqual([first.state, first.primary, first.spaces], ['active', true, ['work', 'personal']]);
  assert.deepEqual(first.allow, ['fixture_send'], 'a list of the first bot only takes away, so it goes on');
  const broken = b.read(brokenItems);
  for (const slug of ['ada', 'ben'])
    assert.ok(
      broken.some((k) => k.startsWith(`${slug}.`)),
      slug,
    );
  const told = b.events('health.changed').filter((e) => e['component'] === 'policy');
  assert.match(JSON.stringify(told.at(-1)?.['detail']), /the bot ada, the bot ben/);

  // One change for all of them, once, also over the next start.
  await b.crash();
  const [offer, ...others] = b.proposals('rule');
  assert.ok(offer !== undefined && others.length === 0);
  assert.match(offer.diff, /^These bots had this before\./);
  assert.match(offer.diff, /ada\.primary/);
  assert.match(offer.diff, /ben\.spaces/);
  await b.sign(offer.id);
  assert.deepEqual([botOf(b, 'ada'), botOf(b, 'ben')], [ada, ben]);
  assert.deepEqual([b.proposals('rule'), b.read(brokenItems)], [[], []]);
  assert.match(b.text('bots/ada/BOT.yaml') ?? '', /primary: true/);
});

test('bot.restore: another change asks again for the rest, and a no is a no', async (t) => {
  const b = await botsStart(t);
  await b.made('ada');
  await b.made('ben');
  await restore(b);
  await b.right('ada.spaces', ['work']);
  const [offer, ...others] = b.proposals('rule');
  assert.ok(offer !== undefined && others.length === 0);
  assert.ok(!offer.diff.includes('ada.spaces') && offer.diff.includes('ben.spaces'));
  await b.route('POST /policy/pending/{id}/decline', {
    ...{ params: { id: offer.id }, body: { clientOpId: 'op' } },
  });
  await b.crash();
  await b.clock.advance(10 * 60_000);
  assert.deepEqual(b.proposals('rule'), []);
  assert.equal(botOf(b, 'ben').state, 'invalid');
});

test('bot.restore: a phone that took the place of another signs once too', async (t) => {
  const b = await botsStart(t);
  await b.made('ada');
  b.tx((x) => x.prepare("UPDATE approval_keys SET state = 'retired' WHERE key_id = ?").run([b.phone.keyId]));
  b.phone = b.device('next');
  await b.clock.advance(10 * 60_000);
  const [offer] = b.proposals('rule');
  await b.sign(offer?.id ?? '');
  assert.equal(botOf(b, 'ada').state, 'active');
});

test('bot.restore: a list is offered without the bot that is gone', async (t) => {
  const b = await botsStart(t);
  for (const slug of ['ada', 'ben', 'cleo']) await b.made(slug);
  await b.right('ada.peers_readable', ['ben', 'cleo']);
  await b.route('DELETE /bots/{slug}', { params: { slug: 'ben' }, body: { keepKnowledge: false } });
  await restore(b);
  const [offer] = b.proposals('rule');
  assert.match(offer?.diff ?? '', /ada\.peers_readable: .* -> \["cleo"\]/);
  await b.sign(offer?.id ?? '');
  assert.deepEqual(botOf(b, 'ada').peers, ['cleo']);
});

test('bot.key_ended: its runs end with the key, and until then no tool is called', async (t) => {
  const b = await botsStart(t);
  await b.made('ada');
  const w = await b.atWork({ thread: b.thread('work', 'ada') });
  const mine = await b.atWork();
  const engine = b.port('engine');
  const cancel = engine.cancel.bind(engine);
  engine.cancel = () => undefined;
  w.ctx.beginStep({ kind: 'tool', tool: 'fixture_read', operation: 'read' });
  b.port('devices').dropApproval(b.phone.deviceId, b.phone.keyId, b.phone.deviceId);
  assert.equal(botOf(b, 'ada').state, 'invalid');
  assert.equal(b.run(w.run.id).state, 'running', 'nobody has ended it yet');
  assert.throws(() => w.ctx.beginStep({ kind: 'tool', tool: 'fixture_read', operation: 'read' }), LeaseLost);
  engine.cancel = cancel;
  cancel(w.run.id, 'bot_invalid');
  await w.end();
  assert.deepEqual([b.run(w.run.id).state, b.run(w.run.id).stateReason], ['cancelled', 'bot_invalid']);
  assert.equal(b.run(mine.run.id).state, 'running', 'the first bot needs no signature');
});

test('bot.key_ended: nobody has to ask for it', async (t) => {
  const b = await botsStart(t);
  await b.made('ada');
  const w = await b.atWork({ thread: b.thread('work', 'ada') });
  b.port('devices').dropApproval(b.phone.deviceId, b.phone.keyId, b.phone.deviceId);
  assert.ok(w.ctx.signal.aborted);
  await w.end();
  assert.deepEqual([b.run(w.run.id).state, b.run(w.run.id).stateReason], ['cancelled', 'bot_invalid']);
});

test('bot.primary_undone: the mark goes back in one step', async (t) => {
  const b = await botsStart(t);
  await b.made('ada');
  await b.right('ada.primary', true);
  assert.deepEqual(primaries(b), ['ada']);
  const { pendingId } = await undo(b, lastChange(b, 'bots/ada/BOT.yaml'));
  assert.deepEqual(primaries(b), ['ada'], 'nothing before the signature');
  await b.sign(pendingId ?? '');
  assert.deepEqual(primaries(b), ['primary']);
  assert.ok(!(b.text('bots/ada/BOT.yaml') ?? '').includes('primary: true'));
});

test('space.join_undone: what the bot learned there stays, unread', async (t) => {
  const b = await botsStart(t);
  await b.made('ada');
  const memory = 'bots/ada/memory/personal/MEMORY.md';
  for (const text of [null, 'Learned at home.\n']) {
    await b.right('ada.spaces', ['work', 'personal']);
    const joined = lastChange(b, 'bots/ada/BOT.yaml');
    if (text !== null) await b.edit(memory, text);
    const { pendingId } = await undo(b, joined);
    assert.equal(b.text(memory), text ?? '');
    await b.sign(pendingId ?? '');
    assert.deepEqual([botOf(b, 'ada').spaces, b.text(memory)], [['work'], text ?? '']);
  }
});

test('bot.loosens: a right that goes back to nothing said is judged by what the bot then has', async (t) => {
  const b = await botsStart(t);
  await b.made('ada');
  const loosens = (key: string, value: Json): boolean =>
    b.read((r) => loosenedBy(r, [{ kind: 'bot_permission', key, value }]).size > 0);
  await b.right('primary.spaces', ['work']);
  await b.right('primary.tools.allow', ['fixture_send']);
  assert.deepEqual(
    [
      ...[
        loosens('primary.spaces', null),
        loosens('primary.spaces', ['work']),
        loosens('primary.tools.allow', null),
      ],
      ...[loosens('ada.tools.allow', null), loosens('ada.primary', true), loosens('primary.primary', true)],
      ...[loosens('ada.mode', 'read_only'), loosens('ada.mode', null), loosens('ada.spaces', ['personal'])],
    ],
    [true, false, true, false, true, false, false, false, true],
  );
  const { diff } = await b.route<{ diff: string }>('POST /policy/pending', {
    body: { items: [{ kind: 'bot_permission', key: 'primary.spaces', value: null }] },
  });
  assert.match(diff, /\(loosens\)\nThe bot primary goes back to the spaces that it began with\.$/);
});

test('bot.rights_change: an automation is asked about with what the bot has when nothing is said', async (t) => {
  const seen: { bot: string; tools: string[]; mode: string }[] = [];
  const digests = {
    affected(bot: string, next: { tools: string[]; mode: string }): AutomationRef[] {
      seen.push({ bot, ...next });
      return [];
    },
    approve: () => undefined,
  };
  const b = await botsStart(t, (h) => h.provide('automationDigests', digests));
  await b.made('ada');
  seen.length = 0;
  for (const bot of ['ada', 'primary'])
    for (const right of ['tools.allow', 'mode'])
      await b.route('POST /policy/pending', {
        body: { items: [{ kind: 'bot_permission', key: `${bot}.${right}`, value: null }] },
      });
  assert.deepEqual(seen, [
    { bot: 'ada', tools: [], mode: 'ask' },
    { bot: 'ada', tools: ['fixture_send'], mode: 'ask' },
    { bot: 'primary', tools: ['*'], mode: 'ask' },
    { bot: 'primary', tools: ['*'], mode: 'ask' },
  ]);
});

test('proposal.pending: the answer says what still waits for a signature', async (t) => {
  const b = await botsStart(t, (h) =>
    h.provide('presence', {
      active: () => [{ deviceId: 'dev', canApprove: true, since: 0 }],
      connected: () => true,
    }),
  );
  await b.made('ada');
  b.write('bots/ada/BOT.yaml', `${b.text('bots/ada/BOT.yaml') ?? ''}mode: run_everything\n`);
  await b.clock.advance(61_000);
  await rest();
  const [p] = b.proposals('home_edit');
  const { pendingId } = await b.accept(p?.id ?? '', { plain: true });
  assert.equal(pendingId, b.proposals('rule')[0]?.id);
  await b.sign(String(pendingId));
  assert.equal(botOf(b, 'ada').mode, 'run_everything');
});

test('space.left: the runs of the bot there end with the change, and nothing of the space is read again', async (t) => {
  const b = await botsStart(t);
  await b.made('ada', { spaces: ['work', 'personal'] });
  const w = await b.atWork({ thread: b.thread('work', 'ada') });
  const home = await b.atWork({ thread: b.thread('personal', 'ada') });
  const queued = `run_${'0'.repeat(25)}1`;
  b.tx((x) =>
    x
      .prepare(
        `INSERT INTO runs (id, root_id, thread_id, bot, space, source, mode, attended, state, model, lane, budget_micro,
           spent_micro, generation, created_at)
         SELECT ?1, ?1, thread_id, bot, space, 'automation', mode, 0, 'queued', '', lane, 0, 0, 0, created_at
         FROM runs WHERE id = ?2`,
      )
      .run([queued, w.run.id]),
  );
  assert.equal(b.run(queued).state, 'queued');
  const c = b.port('spaceContext').of(w.run.id);
  assert.equal(c.accounts().length, 4);
  await b.right('ada.spaces', ['personal']);
  assert.deepEqual(b.run(queued).state, 'cancelled');
  const { state, stateReason } = b.run(w.run.id);
  assert.ok(state === 'cancelled' || String(stateReason).endsWith('left_space'), `${state} ${stateReason}`);
  for (const use of [
    () => c.accounts(),
    () => c.account(b.mail),
    () => c.providers('model'),
    () => c.scopes(),
    () => b.port('spaceContext').of(w.run.id),
  ])
    assert.throws(use, codeIs('policy_blocked'));
  assert.ok(w.ctx.signal.aborted);
  await w.end();
  assert.deepEqual([b.run(w.run.id).state, b.run(w.run.id).stateReason], ['cancelled', 'left_space']);
  assert.equal(b.run(home.run.id).state, 'running');
});

test('space.left: a crash right after the change brings none of its runs back', async (t) => {
  const b = await botsStart(t);
  await b.made('ada', { spaces: ['work', 'personal'] });
  const w = await b.atWork({ thread: b.thread('work', 'ada') });
  const engine = b.port('engine');
  engine.cancel = () => undefined;
  await b.right('ada.spaces', ['personal']);
  assert.equal(b.run(w.run.id).state, 'running');
  await b.crash();
  assert.deepEqual([b.run(w.run.id).state, b.run(w.run.id).stateReason], ['cancelled', 'left_space']);
});

test('notice.thread: what no run caused goes to the bot that is the primary one now', async (t) => {
  const b = await botsStart(t);
  await b.made('ada', { spaces: ['work', 'personal'] });
  const [ada, first, home] = [b.thread('work', 'ada'), b.thread('work'), b.thread('personal', 'ada')];
  const at = (space?: string): string | null =>
    b.read((r) => noticeThread(r, space === undefined ? undefined : [space]));
  assert.equal(at(), first);
  await b.right('ada.primary', true);
  assert.deepEqual([at(), at('work'), at('personal')], [home, ada, home]);
  const other = newSigner(b.newId('dev'));
  b.tx((x) => x.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([other.deviceId, home]));
  assert.deepEqual([at(), at('personal')], [ada, null]);
});
