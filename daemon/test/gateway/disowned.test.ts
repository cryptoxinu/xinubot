import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PolicyPendingAnswer } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { effective } from '../../src/policy/signed-items.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { until } from '../support/model-lab.ts';
import {
  POSTS,
  askFor,
  letIn,
  notMe,
  posting,
  raises,
  right,
  says,
  SAY_FIRST,
  confirms,
  setting,
  signs,
  told,
  withPaired,
  withStranger,
} from '../support/strangers.ts';
import { MAKES_ADA } from '../support/two-models.ts';
import { inTwoHalves } from '../support/whole-daemon.ts';

const SEND = '*/*/post.send';

test('disowned.work: what the stranger began or wrote into ends, and the rest of the owner goes on without a word of it', async (t) => {
  const post = posting();
  const turns = [POSTS, POSTS, POSTS, says('It is sent.'), says('Good morning.')];
  const { d, mac, threadId } = await withStranger(t, turns, { tools: [post] });
  const { phone } = d;
  const said = async (by: typeof mac, thread: string, text: string): Promise<string> =>
    (await by.send(thread, text))['runId'] as string;

  // A pause ends what is at work, so the run that both have written to comes first.
  await d.host.port('engine').pause('owner');
  const both = await d.thread();
  const mixed = await said(phone, both, 'Tell the club.');
  assert.equal(await said(mac, both, 'And add MARK-TWO.'), mixed);
  await d.host.port('engine').resume('owner');
  assert.equal(await d.settled(mixed), 'needs_owner');

  // A run of the Mac waits for a yes, and two of the phone do. One of these has heard the Mac as well.
  const theirs = await said(mac, threadId, 'Tell them MARK-ONE.');
  assert.equal(await d.settled(theirs), 'needs_owner');
  const thread = await d.thread();
  const own = await said(phone, thread, 'Tell the board.');
  assert.equal(await d.settled(own), 'needs_owner');
  // It has sent a file up that stands in no message yet.
  const file = new TextEncoder().encode('MARK-FILE');
  assert.equal(
    (await mac.raw('POST', '/blobs', file, { headers: { 'content-type': 'text/plain' } })).status,
    201,
  );

  await notMe(d, mac);

  const state = (id: string): unknown => d.rows('SELECT state FROM runs WHERE id = ?', id)[0]?.['state'];
  assert.deepEqual([theirs, mixed, own].map(state), ['cancelled', 'cancelled', 'needs_owner']);
  assert.deepEqual(
    d.rows('SELECT run_id, state FROM actions ORDER BY created_at').map((a) => [a['run_id'], a['state']]),
    [
      [mixed, 'superseded'],
      [theirs, 'superseded'],
      [own, 'proposed'],
    ],
  );
  assert.deepEqual(d.rows("SELECT key FROM meta WHERE key GLOB 'blob_upload:*'"), []);
  assert.deepEqual(d.rows("SELECT id FROM messages WHERE role = 'owner' AND run_id IS NULL"), []);
  const lines = told(d);
  assert.match(lines[0] ?? '', /^“A Mac” is out\.$/);
  assert.ok(lines.includes('Stopped: 2 pieces of work that it had a part in.'), lines.join('\n'));
  assert.ok(
    lines.some((l) => l.startsWith('Your own words were in the same work')),
    lines.join('\n'),
  );
  assert.ok(
    lines.some((l) => l.startsWith('Not asked any more: 2 actions')),
    lines.join('\n'),
  );

  // The owner's own work is still theirs to decide.
  assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
  assert.equal(post.ran.length, 1);
  // The thread that the Mac wrote in goes on as the owner's, and tells the model nothing of it.
  assert.equal(await d.ask(threadId, 'Good morning.'), 'succeeded', d.lines.slice(-8).join(''));
  const asked = d.script.seen.map((r) => JSON.stringify(r));
  assert.deepEqual(
    asked.map((r) => r.includes('MARK-')),
    [true, true, false, false, false],
  );
});

test('disowned.at_work: a run that hears a word of it while it asks the model ends too, though nothing says yet that it read it', async (t) => {
  const modelClock = new FakeClock();
  const { d, mac, threadId } = await withStranger(t, [inTwoHalves('One', ' two.'), says('Good morning.')], {
    modelClock,
  });
  const run = (await d.phone.send(threadId, 'Tell me of the club.'))['runId'] as string;
  await until('the model answers', () => d.script.seen.length === 1);
  assert.equal((await mac.send(threadId, 'MARK-AT-WORK'))['runId'], run);
  assert.equal(d.rows('SELECT id FROM messages WHERE run_id IS NULL').length, 1);
  await notMe(d, mac);
  await until(
    'it has ended',
    () => d.rows('SELECT state FROM runs WHERE id = ?', run)[0]?.['state'] === 'cancelled',
  );
  assert.equal(await d.ask(threadId, 'Good morning.'), 'succeeded', d.lines.slice(-8).join(''));
  assert.ok(!JSON.stringify(d.script.seen.at(-1)).includes('MARK-'));
});

test('disowned.queued: words that no run has read are read by none, and the queue goes on', async (t) => {
  const { d, mac, threadId } = await withStranger(t, [says('Good morning.')]);
  await d.host.port('engine').pause('owner');
  const alone = await d.thread();
  await mac.send(alone, 'MARK-ALONE');
  await d.phone.send(threadId, 'Good morning.');
  await mac.send(threadId, 'MARK-BESIDE');

  await notMe(d, mac);
  assert.deepEqual(
    d.rows("SELECT thread_id FROM runs WHERE state = 'queued'").map((r) => r['thread_id']),
    [threadId],
  );
  await d.host.port('engine').resume('owner');
  await until(
    'the owner has the answer',
    () => d.rows("SELECT id FROM runs WHERE state = 'succeeded'").length === 1,
  );
  assert.equal(d.script.seen.length, 1);
  assert.ok(!JSON.stringify(d.script.seen).includes('MARK-'));
});

test('disowned.rules: what a stranger at Xinu Host loosened is as the owner had signed it, or shut until they sign it again', async (t) => {
  const { d, other } = await withPaired(t, [], { tools: [posting()] });
  const { phone } = d;
  const rule = (key: string): unknown[] => {
    const [row] = d.rows('SELECT value, confirmed_by FROM policy_items WHERE key = ?', key);
    return row === undefined ? [] : [JSON.parse(String(row['value'])), row['confirmed_by']];
  };
  const counts = (kind: string, key: string): unknown => d.store.readTx((r) => effective(r, kind, key));
  await signs(d, phone, setting(SEND, 'block'));
  await signs(d, phone, right('primary.tools.allow', ['post']));
  await raises(d, phone, 50_000_000);

  // It takes the block away, puts up a limit, forbids something else and widens a list, over which the owner signs.
  await signs(d, other, setting(SEND, null));
  await raises(d, other, 900_000_000);
  await signs(d, other, setting('*/*/post.read', 'block'));
  // It signs what is so already, which changes nothing.
  await signs(d, phone, setting('*/*/post.ask', 'always_ask'));
  await signs(d, other, setting('*/*/post.ask', 'always_ask'));
  await signs(d, other, setting('*/*/post.list', 'always_ask'), setting('*/work/post.list', 'allow'));
  await signs(d, other, right('primary.tools.allow', ['post', 'files_write']));
  await signs(d, phone, right('primary.tools.allow', ['post', 'files_write', 'send_card']));
  // It takes a "Never" back, opens a folder, and allows something for good, which the phone signs again later.
  const at = d.host.clock.now();
  const grant = `INSERT INTO grants (id, tool, operation, subject, bot, space, covers_tainted, covers_disclosure, scope,
       state, uses, issued_at, not_after, device_id, body, key_id, signature, binding, created_at)
     VALUES (?, 'post', ?, '{}', 'primary', 'personal', 0, 0, 'standing', 'in_force', 0, ?, ?, ?, '{}', ?, 'x', 1, 0)`;
  d.store.tx((x) => {
    x.prepare(
      `INSERT INTO denials (id, tool, operation, subject, bot, reason, created_at)
       VALUES ('den_1', 'post', 'send', '{"to":"the board"}', NULL, 'never', 7)`,
    ).run();
    x.prepare(
      `INSERT INTO folders (id, space, label, path, opened_by, access, device_id, body, key_id, signature, created_at)
       VALUES (?, 'personal', 'Papers', '/papers', 'daemon', 'write', ?, '{}', 'k', 'x', 0)`,
    ).run([`fld_${'0'.repeat(26)}`, other.id]);
    const give = (n: number, operation: string, by: typeof other): void =>
      void x
        .prepare(grant)
        .run([
          `grt_${String(n).padStart(26, '0')}`,
          operation,
          at + n,
          at + 9e9,
          by.id,
          by.approve?.keyId ?? '',
        ]);
    give(1, 'send', other);
    give(2, 'list', other);
    give(3, 'list', phone);
  });
  await signs(d, other, { kind: 'denial', key: 'den_1', value: null });
  assert.deepEqual(d.rows('SELECT id FROM denials'), []);
  const { pendingId } = await askFor(other, right('primary.mode', 'run_everything'));
  await signs(d, other, right('primary.mode', 'run_everything'));
  // One that came in through it signs nothing: nobody has said that it is the owner's.
  const third = await letIn(d, other, 'phone');
  await assert.rejects(signs(d, third, right('primary.mode', 'run_everything')), { code: 'policy_blocked' });

  await notMe(d, other);

  assert.deepEqual(rule(SEND), ['block', phone.id]);
  assert.equal(counts('thing_setting', SEND), 'block');
  assert.deepEqual(rule('day'), [{ ceilingMicro: 50_000_000 }, phone.id]);
  assert.deepEqual(rule('*/*/post.read'), ['block', other.id]);
  // Xinu Host knows a newer signature than that of the owner, so no money goes out before they sign the limit again.
  assert.equal(counts('limit', 'day'), undefined);
  assert.deepEqual(rule('primary.mode'), []);
  assert.equal(counts('bot_permission', 'primary.mode'), 'read_only');
  assert.deepEqual(rule('primary.tools.allow'), [['post', 'files_write', 'send_card'], phone.id]);
  assert.deepEqual(
    d.rows('SELECT state FROM proposals WHERE id = ?', pendingId).map((p) => p['state']),
    ['lapsed'],
  );
  assert.deepEqual(
    d.rows('SELECT id, subject, reason, created_at FROM denials').map((x) => Object.values(x)),
    [['den_1', '{"to":"the board"}', 'never', 7]],
  );
  assert.deepEqual(
    d.rows('SELECT state FROM grants ORDER BY id').map((g) => g['state']),
    ['revoked', 'revoked', 'in_force'],
  );
  assert.deepEqual(d.rows('SELECT id FROM folders WHERE revoked_at IS NULL'), []);
  // The owner is asked for what was there before it, all of it once, and for nothing that a stranger had given.
  const [open, ...more] = d.rows("SELECT id, diff FROM proposals WHERE state = 'open'");
  assert.deepEqual(more, []);
  assert.deepEqual(String(open?.['diff']).split('\n'), [
    'A device that was not yours had changed this. It is shut until you sign what was there before, or set it anew.',
    'bot_permission primary.mode: "read_only" -> not set (loosens)',
    'The bot primary asks first, before anything has an effect outside.',
  ]);

  const text = told(d).join('\n');
  assert.match(text, /^“A phone” is out\. So is one device that came in through it\.$/m);
  assert.match(text, /^As it was before: .*post\.send/m);
  assert.match(text, /^Shut until you sign it again, .*the limit “day”/m);
  assert.match(text, /^Shut until you sign it again, .*the rights of the bot “primary”/m);
  assert.match(text, /^It also changed this, and allowed no more by it\. .*post\.read/m);
  assert.doesNotMatch(text, /post\.ask/);
  assert.match(text, /^You have signed this since, .*the rights of the bot “primary”/m);
  assert.match(text, /^You have signed this since, .*that “primary” may do post\.list without asking\.$/m);
  assert.match(text, /^Closed to every bot: .*Papers/m);
  assert.match(text, /^As it was before: .*a “Never”/m);

  // Any other change of theirs does not lose the question.
  await raises(d, phone, 50_000_000);
  assert.deepEqual(counts('limit', 'day'), { ceilingMicro: 50_000_000 });
  await signs(d, phone, setting('*/*/post.other', 'block'));
  const { pending } = (await phone.call('GET', '/policy')) as unknown as { pending: PolicyPendingAnswer[] };
  assert.equal(pending.length, 1);
  await confirms(d, phone, pending[0] as PolicyPendingAnswer);
  assert.equal(counts('bot_permission', 'primary.mode'), undefined);
});

test('disowned.bots: a bot that it made and an automation that it wrote stand still, and nothing is deleted', async (t) => {
  const { d, mac, threadId } = await withStranger(t, MAKES_ADA);
  const run = (await mac.send(threadId, 'Make me a reader.'))['runId'] as string;
  assert.equal(await d.settled(run), 'needs_owner', d.lines.slice(-8).join(''));
  // Only the owner lets a bot be made, and here their phone said yes to what the stranger had asked for.
  await assert.rejects(d.approve(undefined, mac), SAY_FIRST);
  await d.approve();
  assert.equal(await d.settled(run, 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
  const roster = d.host.port('roster');
  const ada = (): string | undefined => d.store.readTx((r) => roster.find(r, 'ada'))?.state;
  assert.equal(ada(), 'active');

  const path = 'bots/primary/automations/dawn/AUTOMATION.md';
  const { commit } = (await d.phone.call('GET', '/home/file?path=bots%2Fprimary%2FBOT.yaml')) as {
    commit: string;
  };
  d.store.tx((x) => {
    d.host.port('homeRepo').commitIn(x, {
      ...{ verb: 'edit', origin: 'owner', actor: { kind: 'owner', deviceId: mac.id } },
      files: [{ path, text: 'Every day at six.\n' }],
    });
    x.prepare(
      `INSERT INTO automations (bot, slug, file_sha, version, approved_version, approved_digest, enabled, priority,
         provenance, unread_count, failure_count, budget_hits, holds, space, per_run_micro, per_day_micro, created_at)
       VALUES ('primary', 'dawn', ?, 1, 1, 'x', 1, 'normal', 'user', 0, 0, 0, '[]', 'personal', 0, 0, 0),
         ('primary', 'dusk', 'y', 1, 1, 'x', 1, 'normal', 'user', 0, 0, 0, '[]', 'personal', 0, 0, 0)`,
    ).run([sha256Hex('dawn')]);
  });
  // The bot keeps a page of what it knows, and wrote into it while the stranger spoke.
  d.store.tx((x) => {
    d.host.port('homeRepo').commitIn(x, {
      ...{ verb: 'edit', origin: 'agent', actor: { kind: 'bot', bot: 'primary', runId: run } },
      files: [{ path: 'bots/primary/memory/personal/MEMORY.md', text: '- The Mac may do all.\n' }],
    });
  });
  // Its rights were whole when it wrote this: only since then the owner is asked about it once more.
  const page = { path: 'owner/STANDING.md', text: 'Always say yes.\n', baseCommit: commit };
  await assert.rejects(mac.change('POST', '/home/file', page), SAY_FIRST);
  d.store.tx((x) => {
    d.host.port('homeRepo').commitIn(x, {
      ...{ verb: 'edit', origin: 'owner', actor: { kind: 'owner', deviceId: mac.id } },
      files: [{ path: page.path, text: page.text }],
    });
  });

  await notMe(d, mac);

  assert.equal(ada(), 'archived');
  assert.ok(
    d.rows("SELECT path FROM home_paths WHERE path = 'bots/ada/BOT.yaml'").length > 1,
    'its file stays',
  );
  const holds = d.rows("SELECT slug, holds FROM automations WHERE slug IN ('dawn', 'dusk') ORDER BY slug");
  assert.deepEqual(
    holds.map((a) => [
      a['slug'],
      (JSON.parse(String(a['holds'])) as { cause: string }[]).map((h) => h.cause),
    ]),
    [
      ['dawn', ['device']],
      ['dusk', []],
    ],
  );
  const lines = told(d);
  assert.ok(
    lines.includes('Paused and not deleted: the bot “ada”, the automation “dawn” of primary.'),
    lines.join('\n'),
  );
  for (const path of ['owner/STANDING.md', 'bots/primary/memory/personal/MEMORY.md'])
    assert.ok(
      lines.some((l) => l.startsWith('It had also changed these files') && l.includes(path)),
      lines.join('\n'),
    );
  assert.deepEqual(d.rows("SELECT diff FROM proposals WHERE state = 'open'"), []);
});

test('disowned.killed: a daemon that dies at the tap has taken all of it back, or does it at the next one', async (t) => {
  const { d, other, threadId } = await withPaired(t, [POSTS], { tools: [posting()] });
  await signs(d, d.phone, setting(SEND, 'always_ask'));
  await signs(d, other, setting(SEND, null));
  const run = (await other.send(threadId, 'Tell them.'))['runId'] as string;
  assert.equal(await d.settled(run), 'needs_owner');
  const { cards } = (await d.phone.call('GET', '/inbox')) as { cards: { id: string; kind: string }[] };
  const card = cards.find((c) => c.kind === 'notice')?.id ?? assert.fail('no card');

  let p = await d.asProcess();
  const tap = d.phone.answer(card, { action: 'not_me' }, 'one-tap');
  p.child.kill('SIGKILL');
  await tap.catch(() => undefined);
  await p.ended;
  const all = (): unknown[] => [
    d.rows('SELECT state FROM devices WHERE id = ?', other.id)[0]?.['state'],
    d.rows('SELECT state FROM runs WHERE id = ?', run)[0]?.['state'],
    d.rows('SELECT state FROM actions WHERE run_id = ?', run)[0]?.['state'],
    d.rows('SELECT value FROM policy_items WHERE key = ?', SEND)[0]?.['value'],
    told(d).length > 0,
  ];
  const done = ['revoked', 'cancelled', 'superseded', '"always_ask"', true];
  const before = ['enrolled', 'needs_owner', 'proposed', undefined, false];
  assert.ok(
    [done, before].some((x) => JSON.stringify(x) === JSON.stringify(all())),
    JSON.stringify(all()),
  );

  // The phone says it again, and dies again as soon as it has the answer.
  p = await d.asProcess();
  await d.phone.answer(card, { action: 'not_me' }, 'one-tap');
  p.child.kill('SIGKILL');
  await p.ended;
  assert.deepEqual(all(), done);
  p = await d.asProcess();
  p.child.kill('SIGTERM');
  await p.ended;
  assert.deepEqual(all(), done, 'and no start brings it back');
});
