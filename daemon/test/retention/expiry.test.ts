import assert from 'node:assert/strict';
import fs, {
  existsSync,
  mkdirSync,
  readdirSync,
  statSync,
  symlinkSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { StoredAuditLog } from '../../src/audit/log.ts';
import { jobs, registerSystemJob } from '../../src/engine/registry.ts';
import { dearestSearch, overrunOf, ratioOf, usedSince } from '../../src/engine/usage-months.ts';
import { usageReport } from '../../src/engine/report.ts';
import { retentionModule } from '../../src/retention/module.ts';
import { type StoredCall, readJson } from '../../src/tools/stored.ts';
import { DAY_MS } from '../../src/retention/night.ts';
import { dataDir } from '../../src/store/datadir.ts';
import { takeTurn } from '../../src/tasks/sites/pace.ts';
import { allowed, atWork, rest } from '../support/engine-start.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import { fakeModule } from '../support/fake-start.ts';
import {
  BACKGROUND,
  type LoopOptions,
  type LoopTest,
  MAIN,
  calls,
  filler,
  loopLab,
  says,
  textOf,
} from '../support/loop-lab.ts';
import { fakeTool, words } from '../support/tool-start.ts';

const MINUTE = 60_000;

/** The loop, and the retention beside it. The data folder is known once the engine has started. */
async function lab(t: TestContext, o: LoopOptions = {}): Promise<LoopTest> {
  let root = '';
  const notes = fakeTool(
    'notes',
    { read: { does: () => words(filler(20_000, 'a lamp')) }, line: { does: () => words('a lamp') } },
    { forgets: ['text'] },
  );
  const own = retentionModule({
    get dir() {
      return dataDir(root);
    },
  });
  const x = await loopLab(t, [], {
    tools: [notes],
    ...o,
    more: [{ module: own, whenPaused: true }, ...(o.more ?? [])],
  });
  root = x.dir.root;
  x.policy.allow('notes.read', 'notes.line');
  return x;
}
/** The job as the clock starts it. */
const job = async (): Promise<void> => {
  const retention = jobs.get('retention');
  assert.ok(retention !== undefined);
  await retention.fn();
};
/** A night like any other: the one before was a day ago. */
const night = async (x: LoopTest): Promise<void> => {
  lastNight(x, x.clock.now() - DAY_MS);
  await job();
};
const lastNight = (x: LoopTest, at: number): void =>
  x.tx((tx) => {
    tx.prepare(
      `INSERT INTO meta (key, value, created_at) VALUES ('retention_at', ?, 0)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    ).run([String(at)]);
  });
const rows = (x: LoopTest, sql: string, ...p: (string | number)[]): Record<string, unknown>[] =>
  x.store.readTx((r) =>
    r
      .prepare(sql)
      .all(p)
      .map((row) => ({ ...row })),
  );
const count = (x: LoopTest, table: string): number =>
  Number(rows(x, `SELECT count(*) AS n FROM ${table}`)[0]?.['n']);

/** Every row that names a file has one reference to it, and no file has more. */
async function refsAreRight(x: LoopTest): Promise<void> {
  const named = new Map<string, number>();
  const add = (v: unknown): void => {
    if (typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)) named.set(v, (named.get(v) ?? 0) + 1);
  };
  const holds = async (sha256: unknown): Promise<void> => {
    if (typeof sha256 !== 'string') return;
    const stored = await readJson<{ holds?: string[] } & Partial<StoredCall>>(x.h.port('blobs'), sha256);
    for (const f of [...(stored.holds ?? []), ...(stored.result?.holds ?? [])]) add(f);
  };
  for (const s of rows(x, 'SELECT prefix_blob AS a, observation_blob AS b FROM sessions')) {
    for (const v of [s['a'], s['b']]) add(v);
    await holds(s['b']);
  }
  for (const a of rows(x, 'SELECT payload_blob AS a FROM actions')) add(a['a']);
  for (const s of rows(x, 'SELECT result_blob AS a FROM steps')) {
    add(s['a']);
    await holds(s['a']);
  }
  const kept = new Map(
    rows(x, 'SELECT sha256, refs FROM blobs WHERE refs > 0').map((b) => [
      String(b['sha256']),
      Number(b['refs']),
    ]),
  );
  assert.deepEqual([...kept].sort(), [...named].sort());
}

/** How many lines say just this: an exchange that is told word for word. */
const linesOf = (text: string, line: string): number => text.split('\n').filter((l) => l === line).length;

/** One conversation with a long result, and an action that no card shows. */
async function talk(x: LoopTest): Promise<{ thread: string; run: string }> {
  const thread = x.thread();
  x.script.add(calls({ name: 'notes', args: { op: 'read' } }), says('It is about a lamp.'));
  const run = await x.ask(thread, 'What do my notes say?');
  assert.equal(x.run(run).state, 'succeeded', x.f.lines.slice(-4).join(''));
  await x.clock.advance(1_000);
  return { thread, run };
}

test('retention.pace: the nightly job forgets a site after a week and keeps a recent visit', async (t) => {
  const x = await lab(t);
  const { run } = await talk(x);
  const recent = 'https://kestrel.example';
  const visit = (origin: string, daysAgo: number) =>
    x.tx((tx) => takeTurn(tx, origin, { runId: run, now: x.clock.now() - daysAgo * DAY_MS, entry: null }));
  assert.equal(visit('https://rondo.example', 8), null);
  assert.equal(visit(recent, 6), null);
  assert.equal(count(x, 'site_pace'), 2);
  await night(x);
  assert.deepEqual(
    rows(x, 'SELECT origin FROM site_pace'),
    [{ origin: recent }],
    'only the recent visit stays',
  );
});

test('retention.runs: with a clock at 8, 31 and 400 days the detail of a run goes, its totals and the messages stay (ST-186)', async (t) => {
  const x = await lab(t);
  const { thread, run } = await talk(x);
  const w = await atWork(x);
  const sent = await allowed(x, w, { text: 'See you at noon' });
  await x.send(w.ctx, sent.id);
  await w.end();
  const messages = rows(x, 'SELECT * FROM messages ORDER BY rowid');
  const events = rows(x, 'SELECT * FROM events ORDER BY seq');
  const [spent] = rows(x, 'SELECT sum(cost_micro) AS cost, count(*) AS n, sum(output) AS output FROM usage');
  const read = () =>
    x.store.readTx((r) => ({
      ...{ used: usedSince(r, 'fake', 0), ratio: ratioOf(r, 'fake', 'main') },
      ...{ overrun: overrunOf(r), search: dearestSearch(r, 'fake') },
    }));
  const known = read();
  assert.ok(known.used > 0 && known.ratio !== null);
  await refsAreRight(x);

  await x.clock.jump(8 * DAY_MS);
  const steps = count(x, 'steps');
  await night(x);
  assert.equal(count(x, 'steps'), steps, 'the detail of runs has thirty days');

  await x.clock.jump(23 * DAY_MS);
  await night(x);
  // One mark is left of the conversation, which says how far the owner was read.
  assert.deepEqual(
    rows(x, 'SELECT run_id, session_id IS NULL AS aside FROM steps').map((s) => [s['run_id'], s['aside']]),
    [[run, 0]],
  );
  assert.equal(count(x, 'usage') + count(x, 'reservations') + count(x, 'policy_log'), 0);
  const months = rows(x, 'SELECT month, bot, requests, cost_micro, output, private_to FROM usage_months');
  assert.deepEqual(months, [
    {
      month: '2027-01',
      bot: 'primary',
      requests: spent?.['n'],
      cost_micro: spent?.['cost'],
      output: spent?.['output'],
      private_to: '',
    },
  ]);
  assert.deepEqual(read(), known, 'what the next request is reserved by, and what is left of a payment');
  assert.deepEqual(rows(x, 'SELECT * FROM messages ORDER BY rowid'), messages);
  assert.deepEqual(rows(x, 'SELECT * FROM events ORDER BY seq').slice(0, events.length), events);
  // What a second send is known by is there, its words are not.
  const after = x.action(sent.id);
  assert.deepEqual(
    [after.state, after.targetKey, after.textDigest],
    ['confirmed', sent.targetKey, sent.textDigest],
  );
  assert.deepEqual(after.target, { purged: 'expired' });
  assert.ok(!JSON.stringify(rows(x, 'SELECT * FROM actions')).includes('chat-1'));
  assert.ok(rows(x, 'SELECT detail_gone_at AS at FROM runs').every((r) => r['at'] !== null));
  await refsAreRight(x);

  // Nothing is due any more, so nothing is written.
  await x.clock.jump(2 * DAY_MS);
  await night(x);
  const before = JSON.stringify([
    rows(x, 'SELECT * FROM runs'),
    rows(x, 'SELECT * FROM blobs'),
    rows(x, 'SELECT * FROM steps'),
  ]);
  await x.clock.jump(367 * DAY_MS);
  await night(x);
  assert.equal(
    JSON.stringify([
      rows(x, 'SELECT * FROM runs'),
      rows(x, 'SELECT * FROM blobs'),
      rows(x, 'SELECT * FROM steps'),
    ]),
    before,
  );
  assert.deepEqual(rows(x, 'SELECT * FROM messages ORDER BY rowid'), messages);

  // The owner writes again: the bot still has what was said, and does not take the old message for a new one.
  x.script.add(says('The lamp again.'));
  const again = await x.ask(thread, 'And now?');
  assert.equal(x.run(again).state, 'succeeded', x.f.lines.slice(-4).join(''));
  const asked = textOf(x.script.seen.at(-1));
  assert.match(asked, /It is about a lamp\./);
  assert.equal(linesOf(asked, 'What do my notes say?'), 1, asked);
  assert.match(asked, /And now\?$/);
  assert.deepEqual(
    x.sessions(thread).map((s) => s['reason']),
    ['new', 'idle'],
  );
  await refsAreRight(x);
  // Once that is as old, the session before it and its mark go too.
  await x.clock.jump(40 * DAY_MS);
  await night(x);
  assert.equal(x.sessions(thread).length, 1);
  assert.equal(count(x, 'steps'), 1);
  await refsAreRight(x);
});

test('retention.runs: a conversation that goes on keeps its steps, a month that runs its rows, and a tree at work all', async (t) => {
  const x = await lab(t);
  const { thread, run } = await talk(x);
  const old = count(x, 'steps');
  await x.clock.jump(20 * DAY_MS);
  x.script.add(says('Looked.'));
  // No quiet time ends the session for a run that nobody started by hand.
  await x.unattended(thread, 'Look at the news.');
  const usage = count(x, 'usage');
  await x.clock.jump(20 * DAY_MS);
  await night(x);
  assert.ok(old > 1 && count(x, 'steps') > old, 'the next request begins with them');
  assert.ok(count(x, 'usage') < usage && count(x, 'usage') > 0, 'its old usage is in the totals');
  const { history } = await x.context(thread);
  assert.match(JSON.stringify(history), /What do my notes say/);
  // A run below it has not ended for so long.
  const [child, below] = [x.e.newId('run'), x.thread()];
  x.tx((tx) => {
    tx.prepare(
      `INSERT INTO runs (id, root_id, parent_id, thread_id, bot, space, source, mode, attended, state, model, lane, budget_micro,
         spent_micro, generation, created_at)
       SELECT ?, id, id, ?, bot, space, source, mode, 0, 'needs_owner', model, lane, 0, 0, 0, created_at FROM runs WHERE id = ?`,
    ).run([child, below, run]);
  });
  await x.clock.jump(60 * DAY_MS);
  await night(x);
  assert.equal(rows(x, 'SELECT 1 FROM steps WHERE run_id = ?', run).length, old);
  assert.equal(rows(x, 'SELECT detail_gone_at AS at FROM runs WHERE id = ?', run)[0]?.['at'], null);
});

test('retention.runs: after a compaction the notes stay with a conversation whose steps have expired', async (t) => {
  const x = await lab(t);
  const { thread } = await talk(x);
  await x.clock.advance(31 * MINUTE);
  x.script.add(says('Blue.'));
  await x.ask(thread, 'Which colour?');
  assert.equal(x.sessions(thread).length, 2);
  await x.clock.jump(70 * DAY_MS);
  await night(x);
  x.script.add(says('Still blue.'));
  await x.ask(thread, 'Still?');
  const asked = textOf(x.script.seen.at(-1));
  // Each of them once: from the notes of the session before, or from the messages after them.
  for (const said of ['What do my notes say?', 'It is about a lamp.', 'Which colour?', 'Blue.'])
    assert.equal(linesOf(asked, said), 1, `${said} in ${asked}`);
  assert.equal(asked.split('the owner wrote: Which colour?').length, 2, asked);
  assert.doesNotMatch(asked, /a lamp 5 of a long text/);
});

test('retention.files: logs go after seven days, what nobody has touched in tmp/ after one, and a file that nothing refers to', async (t) => {
  const x = await lab(t);
  const now = x.clock.now();
  const at = (path: string, days: number): string => {
    writeFileSync(path, 'x');
    const time = (now - days * DAY_MS) / 1000;
    utimesSync(path, time, time);
    return path;
  };
  const log = (name: string): string => join(x.dir.root, 'logs', name);
  const old = at(log('run-1.md'), 8);
  // Begun long ago and written since: who writes one takes its old lines away.
  const written = ['daemon.log', 'egress.jsonl', 'up.jsonl'].map((name) => at(log(name), 6));
  const [left, used] = [at(join(x.dir.temp, 'left'), 2), at(join(x.dir.temp, 'used'), 0)];
  const { sha256 } = x.tx((tx) =>
    x.h.port('blobs').putIn(tx, Buffer.from('unused'), {
      ...{ mediaType: 'text/plain', origin: 'agent' },
      labels: { spaces: [], private: false, untrusted: false, privateSources: [] },
    }),
  );
  await night(x);
  assert.deepEqual([old, ...written].map(existsSync), [false, true, true, true]);
  assert.ok(readdirSync(x.dir.blobs).includes(sha256), 'an upload is not used yet');
  await x.clock.jump(2 * DAY_MS);
  await night(x);
  assert.deepEqual([left, used].map(existsSync), [false, false]);
  assert.ok(!readdirSync(x.dir.blobs).includes(sha256));
});

test('retention.audit: the bodies about runs go, the chain checks, and what the owner did stays whole', async (t) => {
  const x = await lab(t);
  const { run } = await talk(x);
  const audit = new StoredAuditLog({ store: () => x.store, clock: x.clock });
  x.tx((tx) => {
    for (let i = 0; i < 450; i++)
      audit.append(tx, { kind: 'decision', body: { runId: run, account: `mail-${i}` } });
    audit.append(tx, { kind: 'pairing', body: { deviceId: 'dev_1' } });
    audit.append(tx, { kind: 'approval', body: { grantId: 'grt_1' } });
  });
  await x.clock.jump(45 * DAY_MS);
  x.tx((tx) => audit.append(tx, { kind: 'decision', body: { runId: run, account: 'young' } }));
  await night(x);
  const bodies = rows(x, 'SELECT kind, body FROM audit_log ORDER BY n').map(
    (r) => `${String(r['kind'])} ${String(r['body'])}`,
  );
  assert.equal(bodies.filter((b) => b === 'decision {"purged":"expired"}').length, 450);
  assert.deepEqual(
    bodies.slice(-3).map((b) => b.split(' ')[0]),
    ['pairing', 'approval', 'decision'],
  );
  assert.ok(bodies.slice(-3).every((b) => !b.includes('purged')));
  assert.equal(audit.verify().ok, true);
});

const YEAR = 365 * DAY_MS;

/** What a clock that is wrong for a while may not take, and how it is asked for afterwards. */
async function young(x: LoopTest) {
  const { run } = await talk(x);
  x.tx((tx) => {
    tx.prepare(
      `INSERT INTO policy_log (id, run_id, step, rule_id, answer, at, created_at)
       VALUES ('pol_1', ?1, 1, 'mode.ask', 'ask', ?2, ?2)`,
    ).run([run, x.clock.now()]);
  });
  const files = [join(x.dir.temp, 'at-work'), join(x.dir.root, 'logs', 'egress.jsonl')];
  for (const path of files) {
    writeFileSync(path, 'x');
    utimesSync(path, x.clock.now() / 1000, x.clock.now() / 1000);
  }
  const { sha256 } = x.tx((tx) =>
    x.h.port('blobs').putIn(tx, Buffer.from('not sent yet'), {
      ...{ mediaType: 'text/plain', origin: 'owner', labels: NO_LABELS },
    }),
  );
  const look = () => ({
    limits: x.store.readTx((r) => usageReport(r, x.clock.now())).limits.map((l) => l.spentMicro),
    rows: ['usage', 'steps', 'policy_log'].map((table) => count(x, table)),
    files: files.map(existsSync),
    upload: readdirSync(x.dir.blobs).includes(sha256),
    done: rows(x, 'SELECT detail_gone_at AS at FROM runs WHERE id = ?', run)[0]?.['at'],
  });
  return { look, before: look() };
}

test('retention.clock: a clock that is ahead for a while takes nothing, and no limit goes down (OA-1)', async (t) => {
  const everyMinute = fakeModule('minutes', {
    wire: () => {
      registerSystemJob('minute', 'every@1m', () => Promise.resolve());
    },
  });
  // The first is a year, a minute before the hour of the job, so that this comes twice while the clock is wrong.
  for (const ahead of ['a year', 'to the next month', 'a day']) {
    const x = await lab(t, { more: [everyMinute] });
    // In the zone of this host: the owner wrote on the first day of a month, and it is the night of its last day.
    const at = async (day: (d: Date) => void): Promise<void> => {
      const d = new Date(x.clock.now());
      day(d);
      d.setHours(3, 0, 0, 0);
      await x.clock.jump(d.getTime() - x.clock.now());
    };
    await at((d) => d.setMonth(2, 1));
    await talk(x);
    await at((d) => d.setMonth(3, 0));
    const { look, before } = await young(x);
    assert.ok(before.limits.some((n) => n > 0) && before.rows.every((n) => n > 0) && before.upload);
    lastNight(x, x.clock.now() - DAY_MS);
    const by = ahead === 'a year' ? YEAR + 99 * MINUTE : ahead === 'a day' ? DAY_MS : 2 * DAY_MS;
    x.clock.set(by);
    await x.clock.advance(3 * MINUTE);
    await rest();
    await job();
    x.clock.set(-by);
    await x.clock.advance(2 * MINUTE);
    await job();
    await rest();
    assert.deepEqual(look(), before, ahead);
    // The night after goes on as always.
    await x.clock.jump(33 * DAY_MS);
    await night(x);
    assert.deepEqual([look().rows, look().files, look().upload], [[0, 2, 0], [false, false], false], ahead);
  }
});

test('retention.clock: a daemon that has just been updated or was off for a week waits one night, and one night is had once', async (t) => {
  const x = await lab(t);
  await talk(x);
  const steps = count(x, 'steps');
  await x.clock.jump(40 * DAY_MS);
  await job();
  assert.equal(count(x, 'steps'), steps, 'nobody knows of a night before');
  await x.clock.jump(2 * 60 * MINUTE);
  await job();
  assert.equal(count(x, 'steps'), steps, 'that was the same night');
  await x.clock.jump(7 * DAY_MS);
  await job();
  assert.equal(count(x, 'steps'), steps, 'the last one is too long ago');
  await x.clock.jump(DAY_MS);
  await job();
  assert.equal(count(x, 'steps'), 1);
});

test('retention.files: nothing behind a link in logs/ goes, only the link (OA-2)', async (t) => {
  const x = await lab(t);
  const outside = join(x.dir.root, 'workspaces', 'documents');
  mkdirSync(join(outside, 'deep'), { recursive: true });
  const old = (x.clock.now() - 100 * DAY_MS) / 1000;
  const files = [join(outside, 'will.txt'), join(outside, 'deep', 'photo.txt')];
  const own = join(x.dir.root, 'logs', 'runs');
  mkdirSync(own);
  for (const path of [...files, join(own, 'run-1.md')]) {
    writeFileSync(path, 'x');
    utimesSync(path, old, old);
  }
  symlinkSync(outside, join(x.dir.root, 'logs', 'link'));
  symlinkSync(outside, join(own, 'link'));
  await night(x);
  assert.deepEqual(files.map(existsSync), [true, true]);
  assert.equal(existsSync(join(own, 'run-1.md')), false, 'a folder of our own is looked into');
});

/** Counts as the estimate does, and has so little room that a long text is cut when a session begins. */
const EVEN = { tokensPerByte: 1 / 3.5 };
const TINY = { ...MAIN, ...EVEN, contextTokens: 20_000, maxOutputTokens: 4_000, bindsHistory: false };

test('retention.sessions: what a compaction cut out goes with the session that it opened (OA-3)', async (t) => {
  const x = await lab(t, { models: [TINY, { ...BACKGROUND, ...EVEN }] });
  const thread = x.thread();
  x.script.add(
    calls({ name: 'notes', args: { op: 'read' } }),
    says('## Goal\n- 2027-01-15 08:00: a lamp'),
    says('Read.'),
  );
  await x.sendBlocks(thread, [
    { type: 'text', text: 'What does this say?', inputKind: 'typed' },
    { type: 'text', text: filler(25_000, 'pasted'), inputKind: 'pasted' },
  ]);
  const held = [];
  for (const { sha } of rows(x, 'SELECT observation_blob AS sha FROM sessions'))
    if (typeof sha === 'string')
      held.push(...((await readJson<{ holds?: string[] }>(x.h.port('blobs'), sha)).holds ?? []));
  assert.ok(held.length > 0, 'a text was cut in what the session opened with');
  assert.ok(x.sessions(thread).some((s) => s['reason'] === 'compaction'));
  await refsAreRight(x);
  for (let n = 0; n < 3; n++) {
    await x.clock.jump(70 * DAY_MS);
    x.script.add(says('Yes.'));
    await x.ask(thread, 'Still there?');
    await night(x);
    await refsAreRight(x);
  }
  await x.clock.jump(70 * DAY_MS);
  await night(x);
  await refsAreRight(x);
  assert.equal(x.sessions(thread).length, 1);
  const large = rows(x, 'SELECT size FROM blobs WHERE refs > 0 AND size > 20000');
  assert.deepEqual(large, []);
});

test('retention.calls: once its session is over, no step and no opening has what a tool forgets (OA-4)', async (t) => {
  const x = await lab(t, {
    models: [
      { ...MAIN, ...EVEN, bindsHistory: true },
      { ...BACKGROUND, ...EVEN },
    ],
  });
  const SECRET = 'hunter two in plain words';
  const thread = x.thread();
  for (let n = 1; n <= 4; n++) {
    x.script.add(says(`answer ${n}`));
    await x.ask(thread, filler(9_500, `q${n}`));
  }
  const holding = async (): Promise<string[]> => {
    const found: string[] = [];
    for (const { sha } of rows(
      x,
      `SELECT result_blob AS sha FROM steps UNION SELECT observation_blob FROM sessions`,
    )) {
      if (typeof sha !== 'string') continue;
      const text = JSON.stringify(await readJson(x.h.port('blobs'), sha));
      if (text.includes(SECRET)) found.push(sha);
    }
    return found;
  };
  x.script.add(
    calls(
      { name: 'notes', args: { op: 'line', text: SECRET, n: 1 } },
      {
        name: 'tool_call',
        args: { op: 'call', name: 'notes', operation: 'line', args: { text: SECRET, n: 2 } },
      },
    ),
    says('Read.'),
  );
  const run = await x.ask(thread, 'Read them');
  assert.equal((await holding()).length, 1, 'the step of the model, as the conversation goes on with it');
  await night(x);
  assert.equal((await holding()).length, 1);
  // Too long for one session: the next opens with the last exchanges as they were, the calls among them.
  x.script.add(says('## Goal\n- 2027-01-15 08:00: a lamp'), says('Good morning.'));
  await x.ask(thread, filler(9_500, 'more'));
  assert.deepEqual(
    x.sessions(thread).map((s) => s['reason']),
    ['new', 'compaction'],
  );
  assert.equal((await holding()).length, 2, 'the step, and the opening of the session after it');
  await refsAreRight(x);
  await job();
  assert.equal((await holding()).length, 1, 'the conversation still goes on with the opening');
  await x.clock.advance(31 * MINUTE);
  x.script.add(says('Good evening.'));
  await x.ask(thread, 'Good evening');
  assert.equal(x.sessions(thread).length, 3);
  await job();
  assert.deepEqual(await holding(), []);
  const { sha } =
    rows(x, 'SELECT s.result_blob AS sha FROM steps s WHERE run_id = ? ORDER BY n LIMIT 1', run)[0] ?? {};
  const step = JSON.stringify(await readJson(x.h.port('blobs'), String(sha)));
  assert.match(step, /"op":"line","n":1/);
  assert.match(step, /"operation":"line","args":\{"n":2\}/);
  await refsAreRight(x);
  const after = JSON.stringify(rows(x, 'SELECT * FROM sessions ORDER BY id'));
  await job();
  assert.equal(JSON.stringify(rows(x, 'SELECT * FROM sessions ORDER BY id')), after, 'once');
});

test('retention.runs: no transaction waits for the disk where the mark of a conversation is written (OA-8)', async (t) => {
  const x = await lab(t);
  await talk(x);
  await x.clock.jump(40 * DAY_MS);
  const real = { sync: fs.fsyncSync, tx: x.store.tx.bind(x.store) };
  t.after(() => {
    Object.assign(fs, { fsyncSync: real.sync });
    syncBuiltinESMExports();
  });
  let [open, waits, all] = [0, 0, 0];
  Object.assign(fs, { fsyncSync: () => void ((waits += open), (all += 1)) });
  syncBuiltinESMExports();
  x.store.tx = (fn: never) => {
    open += 1;
    try {
      return real.tx(fn);
    } finally {
      open -= 1;
    }
  };
  await night(x);
  assert.deepEqual([count(x, 'steps'), waits, all > 0], [1, 0, true]);
});

test('retention.rows: a row with a time ahead of now holds up none behind it (OA-9)', async (t) => {
  const x = await lab(t);
  const { run } = await talk(x);
  const audit = new StoredAuditLog({ store: () => x.store, clock: x.clock });
  const add = (many: number): void =>
    x.tx((tx) => {
      const put = tx.prepare(
        `INSERT INTO policy_log (id, run_id, step, rule_id, answer, at, created_at)
         VALUES (?1, ?2, 1, 'mode.ask', 'ask', ?3, ?3)`,
      );
      for (let i = 0; i < many; i++) {
        put.run([`pol_${x.clock.now()}_${many}_${i}`, run, x.clock.now()]);
        audit.append(tx, { kind: 'decision', body: { runId: run, account: `mail-${i}` } });
      }
    });
  add(150);
  x.clock.set(YEAR);
  add(1);
  x.clock.set(-YEAR);
  add(300);
  await x.clock.jump(45 * DAY_MS);
  await night(x);
  assert.equal(count(x, 'policy_log'), 1);
  assert.equal(count(x, `audit_log WHERE body LIKE '%mail-%'`), 1);
});

test('retention.task_runs: with what a task was run goes after ninety days, and that it ran stays', async (t) => {
  const x = await lab(t);
  const { run } = await talk(x);
  x.tx((tx) =>
    tx
      .prepare(
        `INSERT INTO task_runs (id, run_id, bot, task, version, rev, plan, created_at)
         VALUES ('trn_00000000000000000000000001', ?, 'primary', 'tsk-1', 'v1', 1, '{"inputs":["Lisbon"]}', ?)`,
      )
      .run([run, x.clock.now()]),
  );
  const plans = () => rows(x, 'SELECT plan FROM task_runs').map((r) => r['plan']);
  await x.clock.jump(80 * DAY_MS);
  await night(x);
  assert.deepEqual(plans(), ['{"inputs":["Lisbon"]}']);
  await x.clock.jump(11 * DAY_MS);
  await night(x);
  assert.deepEqual(plans(), ['{}']);
});

test('retention.runs: a damaged step costs its own detail, and neither its run nor the night (OA-12)', async (t) => {
  for (const which of ['the first step', 'the last step']) {
    const x = await lab(t);
    const { thread, run } = await talk(x);
    await x.clock.advance(1_000);
    const steps = rows(x, 'SELECT result_blob AS sha FROM steps WHERE session_id IS NOT NULL ORDER BY n');
    const sha = String(steps.at(which === 'the first step' ? 0 : -1)?.['sha']);
    const path = join(x.dir.blobs, sha);
    truncateSync(path, statSync(path).size - 2);
    await x.clock.jump(70 * DAY_MS);
    await night(x);
    assert.equal(count(x, 'steps'), 1, `${which}: the mark of the conversation is left`);
    assert.equal(count(x, 'usage'), 0, which);
    assert.notEqual(
      rows(x, 'SELECT detail_gone_at AS at FROM runs WHERE id = ?', run)[0]?.['at'],
      null,
      which,
    );
    assert.ok(
      x.f.lines.some((l) => l.includes('retention.file')),
      'the log says so',
    );
    assert.deepEqual(rows(x, 'SELECT refs FROM blobs WHERE sha256 = ?', sha), [{ refs: 0 }]);
    // The conversation goes on from its messages.
    x.script.add(says('Still here.'));
    await x.ask(thread, 'Are you there?');
    assert.match(textOf(x.script.seen.at(-1)), /What do my notes say\?/);
  }
});

test('retention.files: what was let go while the clock was ahead goes a day after it is right again (OA-11)', async (t) => {
  const x = await lab(t);
  const blobs = x.h.port('blobs');
  const put = (text: string): string =>
    x.tx(
      (tx) =>
        blobs.putIn(tx, Buffer.from(text), {
          ...{ mediaType: 'text/plain', origin: 'agent', labels: NO_LABELS },
        }).sha256,
    );
  const before = put('written before');
  x.tx((tx) => blobs.addRef(tx, before));
  x.clock.set(YEAR);
  x.tx((tx) => blobs.dropRef(tx, before));
  const ahead = put('written ahead');
  x.clock.set(-YEAR);
  const there = (): boolean[] => [before, ahead].map((sha) => existsSync(join(x.dir.blobs, sha)));
  await night(x);
  assert.deepEqual(there(), [true, true]);
  await x.clock.jump(2 * DAY_MS + 1);
  await night(x);
  assert.deepEqual(there(), [false, false]);
});
