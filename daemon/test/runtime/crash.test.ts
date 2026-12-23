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
const KILLS = 100;
/** Only for one that hangs without a turn to say so; the child finds the rest itself. */
const LONGEST_MS = 60_000;
const MESSAGES = ['more', 'one', 'three', 'two'];
const SENDS = ['more-a', 'one-c', 'one-d', 'three-a', 'three-b', 'two-b', 'two-e'];
const NOTES = ['two-a', 'two-d'];

interface Case {
  name: string;
  /** What kills each start: a write to the database, such as `before 40`, or a fault point, such as `*:30`. */
  faults: string[];
  canLook: boolean;
}
interface Ended {
  killed: boolean;
  code: number | null;
  said: string[];
  errors: string;
}

async function run(root: string, args: string[], fault: string | null): Promise<Ended> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of ['NODE_TEST_CONTEXT', 'XINU_FAULT', 'XINU_CHILD_WRITE']) delete env[k];
  // Hundreds of starts: only the first one compiles the sources.
  env['NODE_COMPILE_CACHE'] = join(dirname(dirname(root)), 'compiled');
  if (fault !== null) env[fault.includes(' ') ? 'XINU_CHILD_WRITE' : 'XINU_FAULT'] = fault;
  const p = spawn(process.execPath, [CHILD, root, ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const late = setTimeout(() => p.kill('SIGTERM'), LONGEST_MS);
  let said = '';
  let errors = '';
  p.stdout.on('data', (d) => (said += String(d)));
  p.stderr.on('data', (d) => (errors += String(d)));
  await once(p, 'close');
  clearTimeout(late);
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
         AND json_extract(payload, '$.runId') = runs.id) AS told FROM runs`,
    )) {
      // Two kills at one call make it the third in a row, which is a limit of the engine.
      const third = kills > 1 && String(r['told']).includes('repeated_call');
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
    // Each send went out, or the model was told that nobody knows, and did not try again (rule 24).
    for (const text of SENDS) {
      const of = actions.filter((a) => a['text'] === text);
      const unsure =
        of.some((a) => a['state'] === 'unconfirmed' || a['state_reason'] === 'lookup') ||
        said.includes(`unknown ${text}`);
      assert.ok(texts.includes(text) || unsure || cut, `${text}: ${JSON.stringify(of)}`);
    }

    assert.deepEqual(all("SELECT id, tool, status FROM steps WHERE status = 'started'"), []);
    assert.deepEqual(all("SELECT id FROM reservations WHERE state = 'held'"), []);
    assert.deepEqual(all('SELECT id FROM leases'), []);
    // The answer to each thread is there once for each run that ended well.
    const twice = all(
      "SELECT run_id FROM messages WHERE role = 'bot' AND blocks LIKE '%All is done.%' GROUP BY run_id HAVING count(*) > 1",
    );
    assert.deepEqual(twice, []);
  } finally {
    db.close();
  }
}

/** Kills the daemon as the case says, starts it a last time, and checks what is left. Answers how often it was killed. */
async function killed(parent: string, port: string, c: Case): Promise<number> {
  const client = c.name.replaceAll(/\W/g, '-');
  const root = join(parent, client, 'data');
  mkdirSync(join(parent, client), { recursive: true });
  const service = serviceAt(port, client);
  await service.setLook(c.canLook);
  const began = String(Date.now());
  const said: string[] = [];
  let kills = 0;
  try {
    for (const fault of [...c.faults, null]) {
      const end = await run(root, [port, client, began], fault);
      said.push(...end.said);
      if (end.killed) kills += 1;
      else assert.equal(end.code, 0, `${end.said.at(-1) ?? ''} ${end.errors.slice(-2_000)}`);
    }
    check(join(root, 'xinu.db'), { done: await service.done(), said, canLook: c.canLook, kills });
  } catch (e) {
    const how = `${c.faults.join(', then ')}; look-up ${c.canLook ? 'on' : 'off'}`;
    throw new Error(`${c.name} (${how})`, { cause: e });
  } finally {
    rmSync(join(parent, client), { recursive: true, force: true });
  }
  return kills;
}

test(`crash.random_point: the loop is killed at ${KILLS} random writes and points, and nothing is lost or done twice`, async (t) => {
  const seed = Number(process.env['XINU_SEED'] ?? Date.now() % 1_000_000);
  console.log(`crash.random_point: seed ${seed}`);
  const random = randomFrom(seed);
  const parent = dirname(tempRoot(t));
  const port = await startService(t);
  mkdirSync(join(parent, 'first'), { recursive: true });
  const whole = await run(join(parent, 'first/data'), [port, 'first', String(Date.now())], null);
  const number = (what: string): number =>
    Number(whole.said.find((l) => l.startsWith(`${what} `))?.split(' ')[1]);
  const writes = number('writes');
  const points = number('points');
  assert.ok(writes > 300 && points > 100, `${whole.said.join('\n')}${whole.errors.slice(-2_000)}`);
  const done = (await serviceAt(port, 'first').done()).map((d) => d.text).sort();
  assert.deepEqual(done, [...SENDS, ...NOTES].sort(), 'without a kill all is done');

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
    const n = await killed(parent, port, c);
    kills += n;
  });
  console.log(`crash.random_point: ${kills} kills over ${writes} writes and ${points} points`);
  assert.ok(kills >= KILLS * 0.7, `only ${kills} kills`);
});
