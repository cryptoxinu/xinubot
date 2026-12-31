import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { noteUpload } from '../../src/gateway/files.ts';
import { COVERED } from '../../src/memory/purge/accounts.ts';
import { wordsOfSkill } from '../../src/memory/purge/skill-words.ts';
import { registerFacts } from '../../src/policy/registries.ts';
import { DAY_MS } from '../../src/retention/night.ts';
import { knownFile } from '../../src/store/file-records.ts';
import { Tries } from '../../src/protection/tries.ts';
import { sha256 } from '../../src/tools/files/hash.ts';
import type { Tool } from '../../src/tools/types.ts';
import { triesModule } from '../../src/tries/module.ts';
import { CANARY, columnsWith, plantFrom, tablesOfAccounts, traces } from '../support/canary.ts';
import { FakeLedger } from '../support/fake-ledger.ts';
import { calls, says } from '../support/loop-lab.ts';
import { type MemoryTest, memoryStart } from '../support/memory-start.ts';
import { night, withNights } from '../support/nights.ts';
import { DEVICE, NO_LABELS } from '../support/temp-store.ts';

const ACCOUNT = `acc_${'0'.repeat(25)}1`;
const OTHER = `acc_${'0'.repeat(25)}2`;
const FROM = `from:${ACCOUNT}`;

/** A tool as a connector has one: what it brings names the account. */
const mail: Tool = {
  ...{ name: 'fixture_mail', description: 'Reads the newest mail.', load: 'always' },
  operations: {
    newest: {
      schema: {
        ...{ type: 'object', additionalProperties: false, required: ['account'] },
        properties: { account: { type: 'string' } },
      },
      ...{ effect: 'read', labels: { returnsUntrusted: true, readsPrivate: true } },
    },
  },
  run(_op, args, ctx) {
    const { account } = args as { account: string };
    const text = account === ACCOUNT ? `Orla writes: ${CANARY} is due.` : 'Ben writes: the pottery opens.';
    const labels = { spaces: [ctx.space], private: true, untrusted: true, privateSources: [`${account}/t7`] };
    return Promise.resolve({ content: [{ type: 'text', text }], origin: 'untrusted', labels });
  },
};
const reads = (account: string): ReturnType<typeof calls> =>
  calls({ name: 'fixture_mail', args: { op: 'newest', account } });

async function begun(
  t: TestContext,
  more: Tool[] = [],
  modules: NonNullable<Parameters<typeof memoryStart>[1]>['modules'] = [],
): Promise<{ x: MemoryTest; ledger: FakeLedger; thread: string }> {
  const ledger = new FakeLedger();
  const tools = [mail, ...more];
  const x = await memoryStart(t, {
    ...{ tools, modules },
    extend(h) {
      ledger.extend(h);
      // Neither names an address or sends anything.
      for (const { name } of tools) registerFacts(name, '*', []);
    },
  });
  const thread = x.chat();
  await x.tell(thread, 'What is new?', reads(ACCOUNT), says(`A bill: ${CANARY}.`));
  assert.match(JSON.stringify(x.asked.filter((r) => r.output === undefined).at(-1)?.messages), /Orla writes/);
  await x.tell(x.chat(), 'And at the other place?', reads(OTHER), says('The pottery opens.'));
  return { x, ledger, thread };
}
/** What the notices "Who tried" in this state say. */
const noticesOf = (x: MemoryTest, state: 'open' | 'resolved'): string[] =>
  x.store.readTx((r) =>
    r
      .prepare(
        "SELECT body ->> '$.text' AS text FROM cards WHERE body ->> '$.code' = 'who_tried' AND state = ? ORDER BY id",
      )
      .all([state])
      .map((c) => String(c['text'])),
  );
async function forgetAll(x: MemoryTest, refs = [FROM]): Promise<string> {
  const p = x.port('purger');
  const g = await p.gather(refs);
  const id = x.tx((t) => p.begin(t, g, false));
  await p.written(id);
  await p.idle();
  return id;
}

test('purge.account: every table that can name an account is known to the purge of one', async (t) => {
  const x = await memoryStart(t);
  assert.deepEqual(
    tablesOfAccounts(x).filter((table) => !COVERED.includes(table)),
    [],
  );
});

test('purge.account: what was noted as a try there goes, with its line and the words of the notice, and that of another stays', async (t) => {
  const x = await memoryStart(t, { modules: [triesModule()] });
  x.chat();
  const tries = new Tries({
    ...{ clock: x.clock, attempts: () => x.port('ownerAttempts') },
    people: () => assert.fail('nobody is vouched for'),
  });
  const tried = (account: string, who: string): void => {
    x.tx((tx) => {
      tries.note(tx, {
        ...{ way: 'mail', kind: 'look_alike', who, address: `${who.replaceAll(' ', '.')}@post.example` },
        ...{
          asked: 'It asks for money',
          done: 'Nothing was done.',
          ref: `m-${who}`,
          account: { id: account },
        },
        line: `${who} asks for money.`,
      });
    });
  };
  tried(OTHER, 'Ben');
  // It has a notice of its own then, which goes with the account.
  tried(ACCOUNT, CANARY);
  assert.equal(noticesOf(x, 'open').length, 1, 'and never a second beside it');
  assert.ok(columnsWith(x).some((c) => c.startsWith('cards.')));
  await forgetAll(x);
  assert.deepEqual(columnsWith(x), []);
  assert.deepEqual(traces(x.dir.root), []);
  assert.equal(x.count('SELECT count(*) FROM noted_tries WHERE account_id = ?', ACCOUNT), 0);
  assert.equal(x.count('SELECT count(*) FROM noted_tries WHERE account_id = ?', OTHER), 1);
  assert.equal(x.count("SELECT count(*) FROM owner_attempts WHERE who = 'Ben'"), 1);
  assert.ok(noticesOf(x, 'resolved').some((text) => text.startsWith('Ben asks for money.')));

  // What somebody tried at the owner's own app came from no account, so its notice stays.
  tried(ACCOUNT, `Another ${CANARY}`);
  x.tx((tx) => {
    x.port('ownerAttempts').note(tx, {
      ...{ kind: 'wrong_pin', way: 'app', who: 'The old phone', isUrgent: true },
      done: 'The app stayed closed.',
    });
  });
  const [there = ''] = noticesOf(x, 'open');
  assert.match(there, /^The old phone typed a wrong PIN/);
  await forgetAll(x);
  assert.deepEqual(noticesOf(x, 'open'), [there]);
  assert.deepEqual(columnsWith(x), []);
});

test('purge.account: a leave of the sign-in ends, its held turns are settled, and the record names it no more (R-637)', async (t) => {
  const x = await memoryStart(t);
  const leave = (account: string): string => {
    const id = `pll_${randomUUID()}`;
    x.tx((tx) =>
      tx
        .prepare(
          `INSERT INTO plan_leaves (id, account_id, work, turns_a_day, signed_at, created_at)
           VALUES (?, ?, 'all', 10, 0, 0)`,
        )
        .run([id, account]),
    );
    return id;
  };
  const turn = (account: string, leaveId: string, step: string, marked: number | null): string => {
    const id = `plt_${randomUUID()}`;
    x.tx((tx) =>
      tx
        .prepare(
          `INSERT INTO plan_turns
             (id, leave_id, account_id, work, day, run_id, root_id, step_id, attempt, state, marked_at, created_at)
           VALUES (?, ?, ?, 'all', '2026-01-01', 'run', 'run', ?, 0, 'held', ?, 0)`,
        )
        .run([id, leaveId, account, step, marked]),
    );
    return id;
  };
  const leaveA = leave(ACCOUNT);
  const sent = turn(ACCOUNT, leaveA, 'stp-sent', 7); // marked: its prompt went out
  const unsent = turn(ACCOUNT, leaveA, 'stp-unsent', null); // reserved, never sent
  const leaveO = leave(OTHER);
  const theirs = turn(OTHER, leaveO, 'stp-other', 9);

  await forgetAll(x);

  const one = (sql: string, id: string): Record<string, unknown> =>
    x.store.readTx((r) => ({ ...(r.prepare(sql).get([id]) as Record<string, unknown>) }));
  // The sign-in's leave ends, by the sign-in, and names the account no more.
  const endedA = one('SELECT account_id, ended_by, ended_at FROM plan_leaves WHERE id = ?', leaveA);
  assert.deepEqual([endedA['account_id'], endedA['ended_by']], ['', 'sign_in']);
  assert.ok(endedA['ended_at'] !== null, 'the leave is ended');
  // A marked turn counts as used, an unmarked one is given back; both stay as a record, naming the account no more.
  assert.deepEqual(one('SELECT state, account_id FROM plan_turns WHERE id = ?', sent), {
    ...{ state: 'used', account_id: '' },
  });
  assert.deepEqual(one('SELECT state, account_id FROM plan_turns WHERE id = ?', unsent), {
    ...{ state: 'released', account_id: '' },
  });
  // Not a byte of the account's name is left in either table.
  assert.equal(x.count('SELECT count(*) FROM plan_leaves WHERE account_id = ?', ACCOUNT), 0);
  assert.equal(x.count('SELECT count(*) FROM plan_turns WHERE account_id = ?', ACCOUNT), 0);
  // Another sign-in keeps its own live leave and held turn, untouched.
  assert.deepEqual(one('SELECT ended_at, account_id FROM plan_leaves WHERE id = ?', leaveO), {
    ...{ ended_at: null, account_id: OTHER },
  });
  assert.deepEqual(one('SELECT state, account_id FROM plan_turns WHERE id = ?', theirs), {
    ...{ state: 'held', account_id: OTHER },
  });
});

test('purge.account: how fast the owner answered its mails is forgotten at once, and that of another one stays', async (t) => {
  const x = await memoryStart(t);
  for (const account of [ACCOUNT, OTHER])
    x.tx((tx) => {
      tx.prepare(
        `INSERT INTO way_past (account_id, ref, space, entity_id, took_ms, created_at)
         VALUES (?, 'r', 'work', 'ent_1', 1, 0)`,
      ).run([account]);
      tx.prepare("INSERT INTO way_marks (space, key, state, created_at) VALUES ('work', ?, 'looked', 0)").run(
        [account],
      );
    });
  await forgetAll(x);
  for (const [account, left] of [
    [ACCOUNT, 0],
    [OTHER, 1],
  ] as const) {
    assert.equal(x.count('SELECT count(*) FROM way_past WHERE account_id = ?', account), left);
    assert.equal(x.count('SELECT count(*) FROM way_marks WHERE key = ?', account), left);
  }
});

test('purge.account: the waits of a purged sign-in go whole, and a run’s stamp of it is blanked (R-637 point 5)', async (t) => {
  const x = await memoryStart(t);
  // A run waiting for a plan sign-in to come free (needs_owner, plan_busy), in its own talk, with its wait row and the
  // sign-in it chose.
  const waits = (account: string, runId: string): void => {
    const thread = x.chat();
    x.tx((tx) => {
      tx.prepare(
        `INSERT INTO runs (id, root_id, thread_id, bot, space, source, mode, attended, state, model, lane,
           budget_micro, spent_micro, generation, wait_ref, plan_account, created_at)
         VALUES (?, ?, ?, 'primary', 'work', 'automation', 'ask', 0, 'needs_owner', '', 'runtime', 0, 0, 0,
           'plan_busy', ?, 0)`,
      ).run([runId, runId, thread, account]);
      tx.prepare('INSERT INTO plan_waits (run_id, account_id, created_at) VALUES (?, ?, 0)').run([
        runId,
        account,
      ]);
    });
  };
  const [mine, theirs] = [`run_${'0'.repeat(25)}1`, `run_${'0'.repeat(25)}2`];
  waits(ACCOUNT, mine);
  waits(OTHER, theirs);

  await forgetAll(x);

  // The wait on the purged sign-in goes whole; the one on another sign-in stands. With its wait row gone, the plan-busy
  // check reads no account for the run and ends its wait with `limit` (plan-busy PB-1/PB-4), so it falls to its chain.
  assert.equal(x.count('SELECT count(*) FROM plan_waits WHERE account_id = ?', ACCOUNT), 0);
  assert.equal(x.count('SELECT count(*) FROM plan_waits WHERE run_id = ?', mine), 0);
  assert.equal(x.count('SELECT count(*) FROM plan_waits WHERE account_id = ?', OTHER), 1);
  // Not a byte of the purged account's name is left on the run that ran on its lane; a run on another sign-in keeps its own.
  const planAccount = (runId: string): unknown =>
    x.store.readTx(
      (r) => r.prepare('SELECT plan_account AS a FROM runs WHERE id = ?').get([runId])?.['a'] ?? null,
    );
  assert.equal(planAccount(mine), null, 'the run that ran on the purged sign-in names it no more');
  assert.equal(planAccount(theirs), OTHER, 'a run on another sign-in keeps its stamp');
});

test('purge.account: what was read there, and everything made with it, is gone from every byte', async (t) => {
  const { x, ledger, thread } = await begun(t);
  plantFrom(x, ACCOUNT);
  const run = x.store.readTx((r) =>
    String(r.prepare('SELECT id FROM runs WHERE thread_id = ?').get([thread])?.['id']),
  );
  const actor = { kind: 'bot', bot: 'primary', runId: run } as const;
  const own = 'bots/primary/notes/work-bills.md';
  const shared = 'bots/primary/notes/work-orla.md';
  x.put({ [shared]: '---\nspace: work\n---\nOrla is a potter.\n' });
  x.tx((tx) => {
    x.port('homeRepo').commitIn(tx, {
      ...{ verb: 'edit', actor, origin: 'agent' },
      files: [
        { path: own, text: `---\nspace: work\n---\n# Bills\n\n${CANARY}: due in May.\n` },
        { path: shared, text: `---\nspace: work\n---\nOrla is a potter.\nShe waits for ${CANARY}.\n` },
      ],
    });
    x.port('auditLog').append(tx, { kind: 'search', body: { runId: run, query: CANARY } });
  });
  assert.ok(columnsWith(x).length > 25, columnsWith(x).join('\n'));

  const id = await forgetAll(x);
  assert.deepEqual(columnsWith(x), []);
  assert.deepEqual(traces(x.dir.root), []);
  assert.ok(x.port('auditLog').verify().ok);
  // The mark that a run was given something of the vault stays, and names neither the account nor the place.
  assert.equal(x.count("SELECT count(*) FROM vault_uses WHERE account_id IS NULL AND place = '{}'"), 1);
  assert.equal(x.file(own), '');
  assert.equal(x.file(shared), '---\nspace: work\n---\nOrla is a potter.\n');

  // What the owner said stays, and so does what came from elsewhere.
  const said = (words: string): number =>
    x.count('SELECT count(*) FROM messages WHERE instr(blocks, ?) > 0', words);
  assert.deepEqual([said('What is new?'), said('The pottery opens.')], [1, 1]);
  // The line for older copies names the account, and no word of it.
  const [line] = ledger.purges();
  assert.ok(line?.tombstoneId === id && line.refs.includes(FROM));
  assert.doesNotMatch(JSON.stringify(line), /quokkatown/);

  // The chat goes on without it, and is no chat about it any more.
  const labels = (): string =>
    x.store.readTx((r) =>
      String(r.prepare('SELECT labels FROM threads WHERE id = ?').get([thread])?.['labels']),
    );
  assert.doesNotMatch(labels(), /acc_/);
  const request = await x.tell(thread, 'And how are you?');
  assert.doesNotMatch(request, /quokkatown/);
});

test('purge.account: what was made of it goes as well after a night has taken the steps of its runs (ME-3)', async (t) => {
  const { x, thread } = await begun(t, [], withNights);
  const run = x.store.readTx((r) =>
    String(r.prepare('SELECT id FROM runs WHERE thread_id = ?').get([thread])?.['id']),
  );
  const [note, page] = ['bots/primary/notes/bills.md', 'bots/primary/notes/later.md'];
  x.tx((tx) =>
    x.port('homeRepo').commitIn(tx, {
      ...{ verb: 'edit', actor: { kind: 'bot', bot: 'primary', runId: run }, origin: 'agent' },
      files: [{ path: note, text: `---\nspace: work\n---\n${CANARY}: due in May.\n` }],
    }),
  );
  x.propose({
    ...{ kind: 'home_edit', target: page, diff: `Pay ${CANARY}.`, short: `Pay ${CANARY}`, origin: 'agent' },
    ...{ source: { runId: run }, change: { target: page }, tainted: true },
  });
  // The talk goes on in another session, so that no mark of the first one stays either.
  await x.away(DAY_MS);
  await x.tell(thread, 'Good morning.');
  await x.away(31 * DAY_MS);
  await night(x);
  assert.equal(x.count('SELECT count(*) FROM steps WHERE run_id = ?', run), 0);
  assert.ok(columnsWith(x).some((c) => c.startsWith('messages.')));

  await forgetAll(x);
  assert.deepEqual(columnsWith(x), []);
  assert.deepEqual(traces(x.dir.root), []);
  const said = (words: string): number =>
    x.count('SELECT count(*) FROM messages WHERE instr(blocks, ?) > 0', words);
  assert.deepEqual([said('What is new?'), said('The pottery opens.')], [1, 1]);
});

for (const isLate of [false, true])
  test(`purge.account: a site is found by the name that the browser wrote before 1340${isLate ? ', also after a night' : ''}`, async (t) => {
    const site = `acc_${'0'.repeat(25)}3`;
    const labels = { spaces: [], private: true, untrusted: true, privateSources: [`account:${site}`] };
    const page: Tool = {
      ...{ ...mail, name: 'fixture_page', description: 'Reads a page of the club.' },
      run: () =>
        Promise.resolve({
          ...{
            content: [{ type: 'text', text: `The club writes: ${CANARY} is open.` }],
            origin: 'untrusted',
          },
          labels,
        }),
    };
    const { x } = await begun(t, [page], isLate ? withNights : []);
    const thread = x.chat();
    const call = calls({ name: 'fixture_page', args: { op: 'newest', account: site } });
    await x.tell(thread, 'What does the club say?', call, says(`It says: ${CANARY}.`));
    if (isLate) {
      await x.away(DAY_MS);
      await x.tell(thread, 'Good morning.');
      await x.away(31 * DAY_MS);
      await night(x);
      assert.equal(x.count("SELECT count(*) FROM steps WHERE tool = 'fixture_page'"), 0);
    }
    await forgetAll(x);
    assert.ok(columnsWith(x).length > 0, 'the other account says nothing of the site');
    await forgetAll(x, [`from:${site}`]);
    assert.deepEqual(columnsWith(x), []);
    assert.deepEqual(traces(x.dir.root), []);
  });

test('purge.account: a note loses the line of a fact from there, and none that only has a word of the chat', async (t) => {
  const { x, thread } = await begun(t);
  await x.tell(thread, 'Thanks', reads(ACCOUNT), says('Good.\nThe kiln is hot.'));
  plantFrom(x, ACCOUNT);
  const rest = `kind, space, subject, predicate, valid_from, origin, labels, sensitivity, known_by, unsure,
    confidence, search_terms, created_at`;
  x.tx((tx) =>
    tx
      .prepare(
        `INSERT INTO facts (id, scope, value, ${rest})
         SELECT ?, 'owner', 'Orla fires on Friday', ${rest} FROM facts WHERE instr(labels, ?) > 0 LIMIT 1`,
      )
      .run([x.e.newId('fct'), ACCOUNT]),
  );
  // What was read has made this chat untrusted, and of such a one no round is kept. One of a chat that is only private is.
  const labels = { spaces: [], private: true, untrusted: false, privateSources: [`${ACCOUNT}/t7`] };
  x.tx((tx) =>
    tx
      .prepare(
        `INSERT INTO chunks (id, kind, scope, space, path, heading, text, origin, labels, file_sha, created_at)
         SELECT ?, 'round', 'thread:' || m.thread_id, 'work', m.id, '', ?, 'agent', ?, m.run_id, m.created_at
         FROM messages m WHERE m.thread_id = ? AND m.role = 'owner' ORDER BY m.n DESC LIMIT 1`,
      )
      .run([x.e.newId('chk'), 'Thanks\nGood.\nThe kiln is hot.', JSON.stringify(labels), thread]),
  );
  const round =
    "SELECT count(*) FROM chunks WHERE kind = 'round' AND text LIKE 'Thanks%' AND instr(labels, ?) > 0";
  assert.equal(x.count(round, ACCOUNT), 1);
  const note = 'bots/primary/notes/week.md';
  const stays = ['Thanks to Eva for the bread.', 'Good. The shop opens at nine.', 'The kiln is hot.'];
  x.put({ [note]: `---\nspace: work\n---\n${['Orla fires on Friday.', ...stays].join('\n')}\n` });
  await forgetAll(x);
  assert.equal(x.file(note), `---\nspace: work\n---\n${stays.join('\n')}\n`);
  assert.equal(x.count(round, ACCOUNT), 0);
});

test('purge.account: a line that a run wrote into one note stays in another where the owner wrote it', async (t) => {
  const { x, thread } = await begun(t);
  const run = x.store.readTx((r) =>
    String(r.prepare('SELECT id FROM runs WHERE thread_id = ?').get([thread])?.['id']),
  );
  const [a, b] = ['bots/primary/notes/a.md', 'bots/primary/notes/b.md'];
  const text = (...lines: string[]): string => ['---', 'space: work', '---', ...lines, ''].join('\n');
  const mine = 'Buy milk and bread.';
  x.put({ [a]: text('Mira paints.'), [b]: text(mine) });
  x.tx((tx) =>
    x.port('homeRepo').commitIn(tx, {
      ...{ verb: 'edit', actor: { kind: 'bot', bot: 'primary', runId: run }, origin: 'agent' },
      files: [
        { path: a, text: text('Mira paints.', mine) },
        { path: b, text: text(mine, 'Orla called.') },
      ],
    }),
  );
  await forgetAll(x);
  assert.equal(x.file(a), text('Mira paints.'));
  assert.equal(x.file(b), text(mine));
});

test('purge.account: a file that the owner has sent too stays, whoever had it first', async (t) => {
  for (const isFirst of [true, false])
    await t.test(isFirst ? 'the owner had it first' : 'the account had it first', async (t) => {
      const labels = { spaces: [], private: true, untrusted: true, privateSources: [`${ACCOUNT}/t7`] };
      const both = Buffer.from('The plan of the house.');
      const only = Buffer.from('The plan of the shed.');
      const unsent = Buffer.from('The plan of the garden.');
      const put = (data: Buffer, origin: 'owner' | 'untrusted'): string => {
        const about = { mediaType: 'text/plain', origin, labels: origin === 'owner' ? NO_LABELS : labels };
        return x.tx((tx) => x.port('blobs').putIn(tx, data, about)).sha256;
      };
      const post: Tool = {
        ...{ ...mail, name: 'fixture_post', description: 'Brings the plans.' },
        run() {
          const files = [both, only, unsent].map((data) => put(data, 'untrusted'));
          return Promise.resolve({
            ...{ content: [{ type: 'text', text: 'Three plans.' }], origin: 'untrusted', labels, files },
          });
        },
      };
      const { x } = await begun(t, [post]);
      const call = calls({ name: 'fixture_post', args: { op: 'newest', account: ACCOUNT } });
      const brought = x.chat();
      const brings = (): Promise<string> => x.tell(brought, 'Get the plans.', call, says('Three plans.'));
      const mine = x.chat();
      const sends = (): Promise<string> =>
        x.tell(mine, [
          {
            ...{ type: 'attachment', blob: put(both, 'owner'), name: 'plan.txt', mediaType: 'text/plain' },
            ...{ size: both.length, inputKind: 'attached' },
          },
        ]);
      for (const next of isFirst ? [sends, brings] : [brings, sends]) await next();
      const known = (data: Buffer, thread: string) =>
        x.store.readTx((r) => knownFile(r, sha256(data), thread));
      assert.deepEqual(known(only, brought)?.labels.privateSources, [`${ACCOUNT}/t7`]);

      // The owner has sent this one up as well, and its message is still to come.
      const upload = { deviceId: DEVICE, sha256: put(unsent, 'owner'), mediaType: 'text/plain' };
      x.tx((tx) => {
        noteUpload(tx, { ...upload, at: x.clock.now() });
      });
      await forgetAll(x);
      const there = (data: Buffer): boolean => existsSync(join(x.dir.blobs, sha256(data)));
      assert.deepEqual([there(both), there(only), there(unsent)], [true, false, true]);
      const left = known(both, mine);
      assert.deepEqual([left?.origin, left?.labels.privateSources], ['owner', []]);
      assert.equal(known(only, brought), null);
    });
});

test('purge.account: an open question about a device stays, also when its card names the account', async (t) => {
  const { x, thread } = await begun(t);
  const labels = { spaces: [], private: true, untrusted: true, privateSources: [`${ACCOUNT}/t7`] };
  const card = x.tx((tx) =>
    tx.putCard({
      ...{ kind: 'notice', threadId: thread, createdBy: 'engine', labels },
      body: {
        code: 'device_enrolled',
        text: 'A Mac can now use Xinu Bot.',
        actions: ['ack', 'not_me'],
        device: { id: DEVICE, shownTo: [] },
      },
    }),
  );
  await forgetAll(x);
  assert.equal(x.count("SELECT count(*) FROM cards WHERE id = ? AND state = 'open'", card), 1);
  assert.equal(x.count("SELECT count(*) FROM events WHERE payload ->> '$.card.id' = ?", card), 1);
  assert.deepEqual(columnsWith(x), []);
});

test('purge.account: what a run has said of a picture goes too, also of one that the owner sent', async (t) => {
  // Nobody reads pictures here, so the rows go by the purge alone, as while that module is off.
  const { x, thread } = await begun(t);
  const run = x.store.readTx((r) =>
    String(r.prepare('SELECT id FROM runs WHERE thread_id = ?').get([thread])?.['id']),
  );
  const put = (words: string): string =>
    x.tx((tx) => {
      const about = { mediaType: 'image/png', origin: 'owner', labels: NO_LABELS } as const;
      const { sha256: made } = x.port('blobs').putIn(tx, Buffer.from(words), about);
      x.port('blobs').addRef(tx, made);
      return made;
    });
  const known = (n: number, blob: string, runId: string): string => {
    const id = `pic_01JZ${String(n).padStart(22, '0')}`;
    x.tx((tx) => {
      tx.prepare(
        `INSERT INTO picture_refs (id, space, blob, page, name, labels, state, description, run_id, created_at)
         VALUES (?, 'work', ?, 0, '', ?, 'shown', ?, ?, 0)`,
      ).run([id, blob, JSON.stringify(NO_LABELS), `The sheet for ${CANARY}.`, runId]);
    });
    return id;
  };
  const [theirs, mine] = [put('the picture of a sheet'), put('the picture of another')];
  const copy = put('its copy');
  x.tx((tx) => {
    tx.prepare(
      `INSERT INTO blob_notes (blob, page, copy_version, copy, text, hides, confidence, coverage, careful, judged_by, created_at)
       VALUES (?, 0, 1, ?, ?, '[]', 90, 10, 1, 'x', 0)`,
    ).run([theirs, copy, `It says ${CANARY}.`]);
    tx.prepare(
      "INSERT INTO picture_reads (space, run_id, blob, page, kind, created_at) VALUES ('work', ?, ?, 0, 'turn', 0)",
    ).run([run, theirs]);
  });
  known(1, theirs, run);
  const other = known(2, mine, 'run_of_another');
  await forgetAll(x);
  const left = (sql: string): unknown[] =>
    x.store.readTx((r) =>
      r
        .prepare(sql)
        .all()
        .map((row) => Object.values(row)[0]),
    );
  assert.deepEqual(left('SELECT id FROM picture_refs'), [other]);
  assert.deepEqual(left('SELECT blob FROM blob_notes'), []);
  assert.deepEqual(left('SELECT blob FROM picture_reads'), [''], 'it still counts for the day');
  const there = (sha: string): boolean => existsSync(join(x.dir.blobs, sha));
  assert.deepEqual([there(theirs), there(copy), there(mine)], [true, false, true]);

  // What went with a message goes with it here as well.
  const chat = x.chat();
  await x.tell(chat, [
    {
      ...{ type: 'attachment', blob: mine, name: 'another.png', mediaType: 'image/png' },
      ...{ size: 22, inputKind: 'attached' },
    },
  ]);
  const said = x.store.readTx((r) =>
    String(r.prepare("SELECT id FROM messages WHERE thread_id = ? AND role = 'owner'").get([chat])?.['id']),
  );
  const { match } = await x.port('purger').gather([said]);
  assert.ok(match.refs.includes(other));
});

test('purge.account: neither a recall nor a search of old talks finds it, and nothing is left to count', async (t) => {
  const { x } = await begun(t);
  plantFrom(x, ACCOUNT);
  const found = async (): Promise<string> => {
    await x.tell(
      ...([x.chat(), 'What does the ledger say?'] as const),
      calls(
        { name: 'memory', args: { op: 'search', query: 'What does the ledger say?' } },
        { name: 'session_search', args: { op: 'search', query: 'ledger' } },
      ),
      says('That is all.'),
    );
    return JSON.stringify(x.asked.filter((r) => r.output === undefined).at(-1)?.messages);
  };
  assert.match(await found(), /quokkatown/);
  await forgetAll(x);
  assert.doesNotMatch(await found(), /quokkatown/);
  const { items } = await x.port('purger').card([FROM], DEVICE);
  assert.deepEqual(
    items.map((i) => i.ref),
    [FROM],
  );
});

test('purge.account: an older copy of the database loses it too, also what the line does not name', async (t) => {
  const { x, ledger } = await begun(t);
  await forgetAll(x);
  const [line] = ledger.purges();
  assert.ok(line);
  // A copy from before: the same account, and a row that the purge never saw.
  x.tx((tx) => tx.prepare("DELETE FROM memory_audit WHERE op LIKE 'purge%'").run([]));
  x.tx((tx) => tx.prepare('DELETE FROM tombstones').run([]));
  plantFrom(x, ACCOUNT);
  await x.port('purger').reapply(line);
  assert.deepEqual(columnsWith(x), []);
});

test('purge.account: a run that still works with it is stopped, and another account keeps what is its own', async (t) => {
  const gate = Promise.withResolvers<void>();
  const isHere = Promise.withResolvers<void>();
  const slow: Tool = {
    ...{ name: 'slow', description: 'It takes its time.', load: 'always' },
    operations: {
      wait: {
        schema: { type: 'object', properties: {}, additionalProperties: false },
        ...{ effect: 'read', labels: { returnsUntrusted: false, readsPrivate: false } },
      },
    },
    async run() {
      isHere.resolve();
      await gate.promise;
      return { content: [{ type: 'text', text: 'Done.' }], origin: 'system' };
    },
  };
  const { x } = await begun(t, [slow]);
  const last = calls({ name: 'slow', args: { op: 'wait' } });
  const working = x.tell(x.chat(), 'What is due?', reads(ACCOUNT), last, says(`It is ${CANARY}.`));
  const stopped = assert.rejects(working, /cancelled/);
  await isHere.promise;
  await forgetAll(x);
  gate.resolve();
  await stopped;
  assert.deepEqual(columnsWith(x), []);
  assert.equal(x.count("SELECT count(*) FROM messages WHERE instr(blocks, 'The pottery opens.') > 0"), 1);
  const { items } = await x.port('purger').card([`from:${OTHER}`], DEVICE);
  assert.ok(items.some((i) => i.preview === 'The pottery opens.'));
});

test('purge.skill_words: what switches a skill off, or keeps it to a space, is no word of a mail', () => {
  const front = [
    ...['name: trips', 'description: >', '  Plans trips.', '  Name: Orla.', 'disable-model-invocation: true'],
    ...['metadata:', '  xinu-spaces:', '    - work', '  xinu-enabled: false', '  xinu-when: Orla writes'],
  ];
  const text = (end: string): string => ['---', ...front, '---', '# Trips', 'name: by train'].join(end);
  const words = ['description: >', '  Plans trips.', '  Name: Orla.', '  xinu-when: Orla writes'];
  assert.deepEqual(wordsOfSkill(text('\n')), [...words, '# Trips', 'name: by train']);
  assert.deepEqual(
    wordsOfSkill(text('\r\n')).map((line) => line.trimEnd()),
    [...words, '# Trips', 'name: by train'],
  );
  assert.deepEqual(wordsOfSkill('Just words.'), ['Just words.']);
});

test('purge.account: the record that the owner acted on a sender goes too', async (t) => {
  const { x } = await begun(t);
  const put = (account: string, n: number) =>
    x.tx((tx) =>
      tx
        .prepare(
          `INSERT INTO finds (id,space,kind,subject,class,state,stage,worth,title,why,fields,evidence,labels,prepared,
       account_id,shows_at,ends_at,over_at,created_at)
     VALUES (?, 'work','bill',?,'power','ended','found',0,'','',
       '{"acted":1,"domain":"power.example"}','[]',
       '{"spaces":["work"],"private":true,"untrusted":true,"privateSources":[]}', '[]', ?,1,2,2,1)`,
        )
        .run([`fnd_${String(n).padStart(26, '0')}`, String(n), account]),
    );
  put(ACCOUNT, 1);
  put(OTHER, 2);
  await forgetAll(x);
  assert.equal(x.count('SELECT count(*) FROM finds WHERE account_id = ?', ACCOUNT), 0);
  assert.equal(x.count('SELECT count(*) FROM finds WHERE account_id = ?', OTHER), 1);
});
