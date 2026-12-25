import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { type Done, serviceAt, startService } from '../support/counting-service.ts';
import { inLanes } from '../support/fault-harness.ts';
import { randomFrom, tempRoot } from '../support/temp-store.ts';

const CHILD = join(import.meta.dirname, '../support/loop-child.ts');
/** The daemons mostly wait, so there may be more of them than processors are free. */
const LANES = 10;
const REASONS = ['tool_calls', 'length', 'end'];
const KILLS = 100;
/** Only for one that hangs without a turn to say so; the child finds the rest itself. */
const LONGEST_MS = 60_000;
const MESSAGES = ['more', 'one', 'rule', 'three', 'two'];
const SENDS = ['more-a', 'one-c', 'one-d', 'three-a', 'three-b', 'three-d', 'two-b', 'two-e'];
const NOTES = ['two-a', 'two-d'];

interface Case {
  name: string;
  /** What kills each start: a write to the database, such as `before 40`, or a fault point, such as `*:30`. */
  faults: string[];
  canLook: boolean;
  /** The calls that the last start begins too late, each once. */
  late?: string[];
}
interface Ended {
  killed: boolean;
  code: number | null;
  said: string[];
  errors: string;
}

async function run(root: string, args: string[], fault: string | null, late: string[] = []): Promise<Ended> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of ['NODE_TEST_CONTEXT', 'XINU_FAULT', 'XINU_CHILD_WRITE']) delete env[k];
  env['XINU_CHILD_LATE'] = late.join(' ');
  // Hundreds of starts: only the first one compiles the sources.
  env['NODE_COMPILE_CACHE'] ??= join(dirname(dirname(root)), 'compiled');
  if (fault !== null) env[fault.includes(' ') ? 'XINU_CHILD_WRITE' : 'XINU_FAULT'] = fault;
  const p = spawn(process.execPath, [CHILD, root, ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const hangs = setTimeout(() => p.kill('SIGTERM'), LONGEST_MS);
  let said = '';
  let errors = '';
  p.stdout.on('data', (d) => (said += String(d)));
  p.stderr.on('data', (d) => (errors += String(d)));
  await once(p, 'close');
  clearTimeout(hangs);
  return {
    ...{ killed: p.signalCode === 'SIGKILL', code: p.exitCode },
    ...{ said: said.split('\n').filter(Boolean), errors },
  };
}

type Row = Record<string, string | number | null>;

/** What the killed daemons and the last one have left. */
function check(
  path: string,
  { done, said, canLook, kills }: { done: Done[]; said: string[]; canLook: boolean; kills: number },
): void {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const all = (sql: string): Row[] => db.prepare(sql).all() as Row[];
    assert.deepEqual(
      said.filter((l) => l.startsWith('bad ')),
      [],
    );
    // No effect twice, neither under one key nor under another.
    const texts = done.map((d) => d.text);
    assert.deepEqual([...texts].sort(), [...new Set(texts)].sort());

    const actions = all(
      "SELECT id, run_id, operation, state, state_reason, json_extract(target, '$.to') AS text FROM actions",
    );
    const keys = new Set(done.filter((d) => !NOTES.includes(d.text)).map((d) => d.key));
    for (const a of actions) {
      const what = JSON.stringify(a);
      if (a['state'] === 'confirmed') assert.ok(keys.has(String(a['id'])), what);
      else if (a['state'] === 'unconfirmed') assert.ok(!canLook, what);
      else {
        assert.ok(['failed', 'superseded', 'expired', 'refused'].includes(String(a['state'])), what);
        assert.ok(!keys.has(String(a['id'])), `it went, and the row does not say so: ${what}`);
      }
    }
    // Every message that was accepted is there once, and was read by a run that has ended.
    const messages = all("SELECT client_op_id, run_id FROM messages WHERE role = 'owner'");
    assert.deepEqual(messages.map((m) => m['client_op_id']).sort(), MESSAGES);
    for (const m of messages) assert.notEqual(m['run_id'], null, JSON.stringify(m));
    let cut = false;
    for (const r of all(
      `SELECT id, state, lease_owner, (SELECT group_concat(payload, ' ') FROM events WHERE type = 'run.state'
         AND json_extract(payload, '$.runId') = runs.id) AS told,
         (SELECT count(*) FROM steps s WHERE s.run_id = runs.id AND s.kind = 'tool' AND s.status = 'failed'
           AND NOT EXISTS (SELECT 1 FROM actions a WHERE a.step_id = s.id AND a.state <> 'superseded')) AS late FROM runs`,
    )) {
      // Two kills at one call, or one and too little time for the next, make it the third in a row: a limit of the engine.
      const third = kills + Number(r['late']) > 1 && String(r['told']).includes('repeated_call');
      cut ||= third;
      assert.ok(['succeeded', 'outcome_unknown'].includes(String(r['state'])) || third, JSON.stringify(r));
      if (r['state'] === 'outcome_unknown')
        assert.ok(
          actions.some(
            (a) =>
              a['run_id'] === r['id'] && (a['state'] === 'unconfirmed' || a['state_reason'] === 'lookup'),
          ),
        );
      assert.equal(r['lease_owner'], null);
    }
    // Each message reached the model, apart from what became of the calls it asks for. Code answers `rule`.
    for (const text of MESSAGES.filter((m) => m !== 'rule'))
      assert.ok(said.includes(`read ${text}`) || cut, `no model has read ${text}`);
    // Each send went out, or the model was told that nobody knows, and did not try again (rule 24).
    for (const text of SENDS) {
      const of = actions.filter((a) => a['text'] === text);
      const unsure =
        of.some((a) => a['state'] === 'unconfirmed' || a['state_reason'] === 'lookup') ||
        said.includes(`unknown ${text}`);
      assert.ok(texts.includes(text) || unsure || cut, `${text}: ${JSON.stringify(of)}`);
    }

    // What code answers is there once with the end of its run, and no model was asked, whatever was killed.
    const handled = all(
      `SELECT r.state, r.handled_by, (SELECT count(*) FROM cards c WHERE c.run_id = r.id) AS cards,
         (SELECT count(*) FROM steps s WHERE s.run_id = r.id) AS steps,
         (SELECT count(*) FROM runs x WHERE x.thread_id = r.thread_id) AS runs
       FROM messages m JOIN runs r ON r.id = m.run_id WHERE m.client_op_id = 'rule'`,
    );
    const once = { state: 'succeeded', handled_by: 'rules', cards: 1, steps: 0, runs: 1 };
    assert.deepEqual(
      handled.map((r) => ({ ...r })),
      [once],
    );

    assert.deepEqual(all("SELECT id, tool, status FROM steps WHERE status = 'started'"), []);
    assert.deepEqual(all("SELECT id FROM reservations WHERE state = 'held'"), []);
    assert.deepEqual(all('SELECT id FROM leases'), []);
    // The answer to each thread is there once for each run that ended well.
    const twice = all(
      "SELECT run_id FROM messages WHERE role = 'bot' AND blocks LIKE '%All is done.%' GROUP BY run_id HAVING count(*) > 1",
    );
    assert.deepEqual(twice, []);
    // An answer that reached its limit goes on, whenever the daemon went down between its two parts.
    const parts = all(
      `SELECT (SELECT count(*) FROM messages b WHERE b.run_id = r.id AND b.role = 'bot' AND b.blocks LIKE '%Nearly done,%') AS first,
         (SELECT count(*) FROM messages b WHERE b.run_id = r.id AND b.role = 'bot' AND b.blocks LIKE '%All is done.%') AS rest
       FROM messages m JOIN runs r ON r.id = m.run_id WHERE m.client_op_id = 'two' AND r.state = 'succeeded'`,
    );
    for (const p of parts) assert.deepEqual({ ...p }, { first: 1, rest: 1 });
  } finally {
    db.close();
  }
}

/** Kills the daemon as the case says, starts it a last time, and checks what is left. Answers each start. */
async function killed(parent: string, port: string, c: Case): Promise<Ended[]> {
  const client = c.name.replaceAll(/\W/g, '-');
  const root = join(parent, client, 'data');
  mkdirSync(join(parent, client), { recursive: true });
  const service = serviceAt(port, client);
  await service.setLook(c.canLook);
  const began = String(Date.now());
  const said: string[] = [];
  const starts: Ended[] = [];
  try {
    for (const fault of [...c.faults, null]) {
      const end = await run(root, [port, client, began], fault, fault === null ? c.late : []);
      said.push(...end.said);
      starts.push(end);
      if (!end.killed) assert.equal(end.code, 0, `${end.said.at(-1) ?? ''} ${end.errors.slice(-2_000)}`);
    }
    const kills = starts.filter((s) => s.killed).length;
    check(join(root, 'xinu.db'), { done: await service.done(), said, canLook: c.canLook, kills });
  } catch (e) {
    const how = `${c.faults.join(', then ')}; look-up ${c.canLook ? 'on' : 'off'}`;
    throw new Error(`${c.name} (${how})`, { cause: e });
  } finally {
    rmSync(join(parent, client), { recursive: true, force: true });
  }
  return starts;
}

/** A start that nobody kills: what it writes and passes, and that all of the work is done. */
async function whole(parent: string, port: string): Promise<(what: string) => number> {
  mkdirSync(join(parent, 'first'), { recursive: true });
  const end = await run(join(parent, 'first/data'), [port, 'first', String(Date.now())], null);
  const done = (await serviceAt(port, 'first').done()).map((d) => d.text).sort();
  assert.deepEqual(
    done,
    [...SENDS, ...NOTES].sort(),
    `without a kill all is done: ${end.errors.slice(-2_000)}`,
  );
  return (what) => Number(end.said.find((l) => l.startsWith(`${what} `))?.split(' ')[1]);
}

test('crash.each_point: killed at every commit of a request, an answer, a receipt, a wait and an end, the loop goes on with what follows', async (t) => {
  const parent = dirname(tempRoot(t));
  const port = await startService(t);
  const number = await whole(parent, port);
  const points = ['ask', 'answer', 'park', 'receipt', 'terminal'].flatMap((p) => [
    `before_${p}_commit`,
    `after_${p}_commit`,
  ]);
  assert.ok(number('after_park_commit') > 0, 'a call waits');
  const cases = points.flatMap((p) =>
    Array.from({ length: number(p) }, (_, i): Case => ({
      ...{ name: `${p} ${i + 1}`, faults: [`${p}:${i + 1}`], canLook: true },
    })),
  );
  assert.ok(cases.length >= 4 * 8, `${cases.length} cases`);
  let kills = 0;
  /** What the model had said last when the answer was stored and nothing had followed from it yet. */
  const last = new Set<string>();
  const each = async (c: Case): Promise<void> => {
    const [first] = await killed(parent, port, c);
    if (first?.killed !== true) return;
    kills += 1;
    if (c.name.startsWith('after_answer_commit')) last.add(first.said.at(-1) ?? '');
  };
  await inLanes(LANES, cases, each);
  console.log(`crash.each_point: ${kills} kills in ${cases.length} cases`);
  assert.ok(kills >= cases.length * 0.9, `only ${kills} kills`);
  // Conversations go on side by side, so which answer the third commit holds differs from start to start.
  const answers = cases.filter((c) => c.name.startsWith('after_answer_commit'));
  const missed = (): boolean => REASONS.some((reason) => !last.has(`answer ${reason}`));
  for (let again = 1; again <= 4 && missed(); again++)
    await inLanes(
      LANES,
      answers.map((c) => ({ ...c, name: `${c.name} again ${again}` })),
      each,
    );
  for (const reason of REASONS) assert.ok(last.has(`answer ${reason}`), reason);
});

test('crash.late_call: a call that had no time to begin is made again, and no send is left out', async (t) => {
  const parent = dirname(tempRoot(t));
  const port = await startService(t);
  const late = ['more-a'];
  // Killed before any answer is stored, so that no kill has cut the same call: the third in a row would end the run.
  const kills = ['before_ask_commit:1', 'after_ask_commit:1', 'before_answer_commit:1'];
  const cases = [[], ...kills.map((k) => [k])].map((faults, i): Case => ({
    ...{ name: `late ${i}`, faults, canLook: true, late },
  }));
  let begun = 0;
  await inLanes(LANES, cases, async (c) => {
    const starts = await killed(parent, port, c);
    begun += starts.flatMap((s) => s.said).filter((l) => l.startsWith('late ')).length;
  });
  assert.equal(begun, cases.length * late.length);
});

test(`crash.random_point: the loop is killed at ${KILLS} random writes and points, and nothing is lost or done twice`, async (t) => {
  const seed = Number(process.env['XINU_SEED'] ?? Date.now() % 1_000_000);
  console.log(`crash.random_point: seed ${seed}`);
  const random = randomFrom(seed);
  const parent = dirname(tempRoot(t));
  const port = await startService(t);
  const number = await whole(parent, port);
  const writes = number('writes');
  const points = number('points');
  assert.ok(writes > 300 && points > 100, `${writes} writes and ${points} points`);

  const at = (w: number, p: number): string =>
    random(2) === 0 ? `${random(2) === 0 ? 'before' : 'after'} ${1 + random(w)}` : `*:${1 + random(p)}`;
  const cases = Array.from({ length: KILLS }, (_, i): Case => ({
    name: `random ${i}`,
    // Every third one is killed again while it recovers or soon after.
    faults: i % 3 === 0 ? [at(writes, points), at(120, 40)] : [at(writes, points)],
    canLook: random(2) === 0,
  }));
  let kills = 0;
  await inLanes(LANES, cases, async (c) => {
    // First the wait and then the sum, as the lanes count side by side.
    const starts = await killed(parent, port, c);
    kills += starts.filter((s) => s.killed).length;
  });
  console.log(`crash.random_point: ${kills} kills over ${writes} writes and ${points} points`);
  assert.ok(kills >= KILLS * 0.7, `only ${kills} kills`);
});
