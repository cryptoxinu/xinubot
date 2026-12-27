import assert from 'node:assert/strict';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { HomeFile, JsonObject } from '@xinu/proto';
import { type BotsTest, RECIPE, botsStart } from '../support/bots-start.ts';
import { rest } from '../support/engine-start.ts';
import { gitIn } from '../support/real-git.ts';
import { codeIs } from '../support/temp-store.ts';

const SOUL = 'bots/primary/SOUL.md';
const slugs = (b: BotsTest) =>
  b.read((r) =>
    b
      .port('roster')
      .all(r)
      .map((x) => `${x.slug} ${x.state}`),
  );

test('home.seed: one commit makes both spaces and one bot, once', async (t) => {
  const b = await botsStart(t);
  assert.deepEqual(slugs(b), ['primary active']);
  assert.equal(b.commits(), 1);
  for (const space of ['work', 'personal']) {
    assert.ok(existsSync(join(b.root, `bots/primary/memory/${space}/MEMORY.md`)));
    assert.ok(existsSync(join(b.root, `spaces/${space}/SPACE.md`)));
  }
  await b.crash();
  assert.equal(b.commits(), 1);
  assert.deepEqual(b.proposals(), []);
});

test('home.outside_edit', async (t) => {
  const b = await botsStart(t, (h) =>
    h.provide('presence', {
      active: () => [{ deviceId: 'dev', canApprove: true, since: 0 }],
      connected: () => true,
    }),
  );
  // A card stands in a thread.
  b.thread();
  const before = b.text(SOUL);
  const look = async (): Promise<void> => {
    await b.clock.advance(61_000);
    await rest();
  };

  await t.test('an edit on the disk changes nothing and is asked for once', async () => {
    b.write(SOUL, 'Somebody else wrote this.\n');
    await look();
    await look();
    const [p, ...others] = b.proposals();
    assert.equal(others.length, 0);
    assert.deepEqual([p?.kind, p?.origin, p?.tainted, p?.target], ['home_edit', 'untrusted', true, SOUL]);
    assert.match(p?.diff ?? '', /^\+Somebody else wrote this\.$/m);
    assert.equal(b.text(SOUL), before);
    assert.equal(b.cards('proposal').length, 1);
    assert.equal(b.commits(), 1);

    b.write(SOUL, 'And then this.\n');
    await look();
    assert.deepEqual(
      b.cards('proposal').map((c) => c.state),
      ['superseded', 'open'],
    );
    await b.accept(b.proposals()[0]?.id ?? '', { plain: true });
    assert.equal(b.text(SOUL), 'And then this.\n');
    const [last] = b.read((r) => r.prepare('SELECT origin FROM home_changes ORDER BY n DESC').all([]));
    assert.equal(last?.['origin'], 'owner');
  });

  await t.test('a rejected one is put back, and not asked for again', async () => {
    for (let i = 0; i < 2; i++) {
      b.write(SOUL, 'Never.\n');
      await look();
      if (i === 0) await b.reject(b.proposals()[0]?.id ?? '');
      await rest();
      assert.deepEqual(b.proposals(), []);
      assert.equal(b.onDisk(SOUL), 'And then this.\n');
    }
  });

  await t.test('a commit by hand is one more edit of the disk', async () => {
    b.write(SOUL, 'By hand.\n');
    gitIn(b.root, 'add', SOUL);
    gitIn(b.root, '-c', 'user.name=x', '-c', 'user.email=x@x.example', 'commit', '-qm', 'by hand');
    await look();
    assert.equal(b.text(SOUL), 'And then this.\n');
    const [p] = b.proposals();
    assert.match(p?.diff ?? '', /By hand/);
    await b.accept(p?.id ?? '', { plain: true });
    assert.equal(b.text(SOUL), 'By hand.\n');
    assert.equal(gitIn(b.root, 'status', '--porcelain'), '');
  });

  await t.test('a commit by hand whose file was put back waits until it has its answer', async () => {
    b.write(SOUL, 'By hand again.\n');
    gitIn(b.root, 'add', SOUL);
    gitIn(b.root, '-c', 'user.name=x', '-c', 'user.email=x@x.example', 'commit', '-qm', 'again');
    b.write(SOUL, 'By hand.\n');
    await look();
    const [first] = b.proposals();
    await look();
    await b.crash();
    await look();
    const [p, ...others] = b.proposals();
    assert.deepEqual([p?.id, others.length], [first?.id, 0]);
    assert.equal(b.text(SOUL), 'By hand.\n');
    await b.accept(p?.id ?? '', { plain: true });
    assert.equal(b.onDisk(SOUL), 'By hand again.\n');
  });

  await t.test('what cannot be used is told once and stays without effect', async () => {
    b.write('bots/primary/BOT.yaml', 'name: A\nname: B\n');
    await look();
    await look();
    assert.deepEqual(b.proposals(), []);
    const told = b.cards('notice').filter((c) => c.body['code'] === 'home_unusable');
    assert.equal(told.length, 1);
    assert.match(JSON.stringify(told[0]?.body), /bots\/primary\/BOT\.yaml/);
    assert.deepEqual(slugs(b), ['primary active']);
  });

  await t.test('and a file that is gone is a removal to be asked for', async () => {
    b.write('bots/primary/BOT.yaml', b.text('bots/primary/BOT.yaml') ?? '');
    rmSync(join(b.root, 'owner/PROFILE.md'));
    await look();
    assert.deepEqual(
      b.proposals().map((p) => p.target),
      ['owner/PROFILE.md'],
    );
    assert.equal(
      b.cards('notice').filter((c) => c.state === 'open' && c.body['code'] === 'home_unusable').length,
      0,
    );
  });
});

for (const size of [60_000, 104_000])
  test(`home.routes: an edit too long to preview cannot be taken back unseen with ${size} letters`, async (t) => {
    const b = await botsStart(t);
    const path = 'spaces/work/notes/long.md';
    const text = 'a'.repeat(size);
    const { commit = '' } = await b.edit(path, text, '');
    const { commits } = await b.route<{ commits: JsonObject[] }>('GET /home/history', { query: { path } });
    assert.deepEqual([commits[0]?.['stays'], commits[0]?.['back']], ['unavailable', undefined]);
    await assert.rejects(
      b.route('POST /home/revert', { body: { commit, clientOpId: 'op' } }),
      codeIs('conflict'),
    );
    assert.equal(b.text(path), text);
  });

test('home.routes: an edit names what it changed, and is taken back', async (t) => {
  const b = await botsStart(t);
  const old = b.commitOf(SOUL);
  const was = b.text(SOUL);
  const { commit = '', changeId = '' } = await b.edit(SOUL, 'One.\n');
  assert.deepEqual(await b.route('GET /home/file', { query: { path: SOUL } }), {
    ...{ path: SOUL, text: 'One.\n', commit, cap: 2000 },
  });
  await assert.rejects(b.edit(SOUL, 'Two.\n', old), (e: unknown) => {
    const { code, details } = e as { code: string; details: JsonObject };
    assert.deepEqual([code, details['text']], ['conflict', 'One.\n']);
    return true;
  });
  const history = await b.route<{ commits: Record<string, string | undefined>[] }>('GET /home/history', {
    query: { path: SOUL, limit: 10 },
  });
  assert.deepEqual(
    history.commits.map((c) => c['commit']),
    [commit, old],
  );
  // Each says what it changed, and what taking it back would change now, before anybody does that.
  const [newest, first] = history.commits;
  assert.match(newest?.['diff'] ?? '', /^\+One\.$/m);
  assert.match(newest?.['back'] ?? '', /^-One\.$/m);
  assert.deepEqual([newest?.['stays'], first?.['stays']], [undefined, 'first']);
  await b.route('POST /home/revert', { body: { commit: changeId, clientOpId: 'op' } });
  assert.equal(b.text(SOUL), was);
  const after = await b.route<{ commits: JsonObject[] }>('GET /home/history', { query: { path: SOUL } });
  const undone = after.commits.find((c) => c['changeId'] === changeId);
  assert.deepEqual([undone?.['stays'], undone?.['back']], ['done', undefined]);
  for (const path of ['../xinu.db', 'bots/primary/../../x', 'spaces/work/accounts.yaml', 'nothing.txt'])
    await assert.rejects(b.edit(path, 'x'), codeIs('invalid_argument'), path);
  await assert.rejects(b.edit('rules/rules.yaml', 'items: []', ''), codeIs('invalid_argument'));
  await assert.rejects(b.route('GET /home/file', { query: { path: '../xinu.db' } }), codeIs('not_found'));
  await assert.rejects(b.edit('bots/nobody/SOUL.md', 'x', ''), codeIs('not_found'));
});

test('home.shipped: what nobody has changed yet can be read, listed and changed', async (t) => {
  const b = await botsStart(t);
  const file = (path: string) => b.route<HomeFile>('GET /home/file', { query: { path } });
  const card = 'owner/voices/work-team/CARD.md';
  const ours = await file(card);
  assert.deepEqual([ours.commit, ours.cap], ['', 1500]);
  assert.equal((ours.data as JsonObject)['register'], 'business');
  const map = (await file('owner/audiences.yaml')).data as JsonObject;
  assert.ok(Array.isArray(map['audiences']) && Array.isArray(map['map']));

  const { commit = '' } = await b.edit(card, `${ours.text}Say hello first.\n`, '');
  const mine = await file(card);
  assert.deepEqual([mine.commit, mine.text.endsWith('Say hello first.\n')], [commit, true]);
  // A folder names the ones that ship beside his own, each once.
  const { files = [] } = await file('owner/voices/');
  assert.deepEqual(
    files.filter((f) => f.path === card),
    [{ path: card, commit }],
  );
  assert.ok(files.some((f) => f.path === 'owner/voices/owner-chat/CARD.md' && f.commit === ''));
  await assert.rejects(file('spaces/nowhere'), codeIs('not_found'));
});

test('bot.archive', async (t) => {
  const b = await botsStart(t);
  await b.made('ada', { spaces: ['work', 'personal'] });
  await b.made('ben');
  await b.right('ben.peers_readable', ['ada']);
  const say = (archived: boolean, slug = 'ada') =>
    b.route<{ changeId: string }>('POST /bots/{slug}/archive', {
      ...{ params: { slug }, body: { archived, clientOpId: 'op' } },
    });
  const w = await b.atWork({ bot: 'ada' });
  const scopes = async () => {
    const x = await b.atWork({ bot: 'ben' });
    const all = b
      .port('spaceContext')
      .of(x.run.id)
      .scopes()
      .map((s) => s.scope);
    await x.end();
    return all;
  };
  assert.ok((await scopes()).includes('bot:ada@work'));

  await say(true);
  await rest();
  assert.ok(w.ctx.signal.aborted, 'the run at work ends');
  assert.deepEqual(slugs(b), ['primary active', 'ada archived', 'ben active']);
  assert.ok(!(await scopes()).includes('bot:ada@work'));
  assert.throws(() => b.read((r) => b.port('roster').require(r, 'ada', 'work')), {
    ...{ code: 'conflict' },
  });
  assert.ok(
    b.grant({
      tool: 'fixture_send',
      operation: 'send',
      subject: { kind: 'account', account: b.mail },
      bot: 'ada',
    }),
  );
  await say(false);
  assert.deepEqual(slugs(b), ['primary active', 'ada active', 'ben active']);
  // One tap takes it back from the history too.
  const { changeId } = await say(true);
  assert.deepEqual(slugs(b), ['primary active', 'ada archived', 'ben active']);
  await b.route('POST /home/revert', { body: { commit: changeId, clientOpId: 'op' } });
  assert.deepEqual(slugs(b), ['primary active', 'ada active', 'ben active']);

  await assert.rejects(say(true, 'primary'), codeIs('conflict'));
  const path = 'bots/ada/BOT.yaml';
  await assert.rejects(b.edit(path, `${b.text(path) ?? ''}archived: true\n`), codeIs('invalid_argument'));
  const p = await b.atWork({ bot: 'primary' });
  await assert.rejects(
    b.admin(p, 'propose_edit', {
      ...{ bot: 'ada', path: 'BOT.yaml', newText: `${b.text(path) ?? ''}archived: true\n` },
      ...{ baseCommit: b.commitOf(path), reason: 'Tidy up' },
    }),
    codeIs('invalid_argument'),
  );
});

test('bot.remove_keeps: what is shared, what ends and what a revert brings back', async (t) => {
  const shared: string[] = [];
  let fails = false;
  const b = await botsStart(t, (h) =>
    h.provide('knowledge', {
      share(bot, space) {
        if (fails && space === 'personal') return Promise.reject(new Error('a crash'));
        shared.push(`${bot}@${space}`);
        return Promise.resolve({ shared: 2, proposed: 1 });
      },
    }),
  );
  await b.made('ada', { spaces: ['work', 'personal'] });
  await b.made('ben', { spaces: ['work', 'personal'] });
  await b.right('ada.mode', 'read_only');
  const remove = (slug: string, keepKnowledge: boolean) =>
    b.route<{ changeId: string; shared: number; proposed: number }>('DELETE /bots/{slug}', {
      ...{ params: { slug }, body: { keepKnowledge, clientOpId: 'op' } },
    });
  const thread = b.thread('work', 'ada');
  const grant = b.grant({
    ...{ tool: 'fixture_send', operation: 'send', bot: 'ada' },
    subject: { kind: 'account', account: b.mail },
  });
  await b.route('POST /policy/pending', {
    body: { items: [{ kind: 'bot_permission', key: 'ada.mode', value: 'ask' }] },
  });
  assert.equal(b.proposals('rule').length, 1);

  fails = true;
  await assert.rejects(remove('ada', true));
  assert.ok(slugs(b).includes('ada active'), 'it stays when the sharing broke off');
  fails = false;
  shared.length = 0;
  const { changeId, ...counts } = await remove('ada', true);
  assert.deepEqual([shared, counts['shared' as never]], [['ada@work', 'ada@personal'], 4]);
  assert.deepEqual(slugs(b), ['primary active', 'ben active']);
  assert.equal(b.text('bots/ada/SOUL.md'), null);
  assert.ok(!existsSync(join(b.root, 'bots/ada')));
  assert.equal(b.grantRow(grant).state, 'revoked');
  assert.deepEqual(b.proposals('rule'), []);
  assert.ok(b.read((r) => r.prepare('SELECT 1 FROM threads WHERE id = ?').get([thread])));

  await t.test('its name is not given to another', async () => {
    const { state, report } = await b.bring(RECIPE, 'ada');
    assert.deepEqual([state, report.error], ['failed', 'conflict']);
  });
  await t.test('a revert brings the folder back, and no right before a signature', async () => {
    const back = await b.route<{ pendingId: string; changeId: string }>('POST /home/revert', {
      body: { commit: changeId, clientOpId: 'op' },
    });
    await assert.rejects(
      b.route('POST /home/revert', { body: { commit: back.changeId, clientOpId: 'op' } }),
      codeIs('conflict'),
    );
    const rights = () => b.read((r) => b.port('roster').find(r, 'ada')?.rights);
    assert.equal(b.text('bots/ada/SOUL.md'), 'Ada keeps the reading list.\n');
    assert.deepEqual([rights()?.spaces, rights()?.allow], [[], []]);
    assert.ok(slugs(b).includes('ada invalid'));
    await b.sign(back.pendingId);
    assert.deepEqual(rights()?.spaces, ['work', 'personal']);
    assert.deepEqual([rights()?.allow, rights()?.mode], [['fixture_send'], 'read_only']);
    assert.equal(b.grantRow(grant).state, 'revoked');
  });
  await t.test('without the switch nothing is shared, and the primary bot stays', async () => {
    shared.length = 0;
    await remove('ben', false);
    assert.deepEqual(shared, []);
    await assert.rejects(remove('primary', false), codeIs('conflict'));
  });
  await t.test('the history of even one file cannot remove a bot', async () => {
    await b.made('cleo');
    const permission = b.grant({
      ...{ tool: 'fixture_send', operation: 'send', bot: 'cleo' },
      subject: { kind: 'account', account: b.mail },
    });
    const state = b.grantRow(permission).state;
    const path = 'bots/cleo/SOUL.md';
    const { commits } = await b.route<{ commits: JsonObject[] }>('GET /home/history', { query: { path } });
    const [made] = commits;
    assert.deepEqual([made?.['stays'], made?.['back']], ['remove', undefined]);
    const before = b.commits();
    for (const commit of [made?.['changeId'], made?.['commit']]) {
      assert.ok(typeof commit === 'string');
      await assert.rejects(
        b.route('POST /home/revert', { body: { commit, clientOpId: 'op' } }),
        codeIs('conflict'),
      );
    }
    assert.equal(b.commits(), before);
    assert.equal(b.grantRow(permission).state, state);
    assert.ok(slugs(b).includes('cleo active'));
    assert.deepEqual(shared, []);
  });
});
