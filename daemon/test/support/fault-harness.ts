import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { serviceAt } from './counting-service.ts';

const CHILD = join(import.meta.dirname, 'engine-child.ts');
/** Only for one that hangs without a turn to say so; `engine-child.ts` finds the rest itself. */
const LONGEST_MS = 60_000;

export interface Ended {
  killed: boolean;
  code: number | null;
  said: string[];
  errors: string;
}

/**
 * Runs the daemon of `engine-child.ts` until it is done or killed. `fault`: the value of `XINU_FAULT`, or a write of the
 * first message that it accepts, such as `before 3`.
 */
export async function runDaemon(o: {
  root: string;
  port: string;
  client: string;
  began: number;
  fault?: string;
  list?: true;
}): Promise<Ended> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env['NODE_TEST_CONTEXT'];
  delete env['XINU_FAULT'];
  delete env['XINU_CHILD_WRITE'];
  // Hundreds of starts: only the first one compiles the sources.
  env['NODE_COMPILE_CACHE'] ??= join(dirname(dirname(o.root)), 'compiled');
  if (o.fault !== undefined) env[o.fault.includes(' ') ? 'XINU_CHILD_WRITE' : 'XINU_FAULT'] = o.fault;
  const args = [CHILD, o.root, o.port, o.client, String(o.began), ...(o.list === true ? ['list'] : [])];
  const p = spawn(process.execPath, args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const late = setTimeout(() => p.kill('SIGTERM'), LONGEST_MS);
  let said = '';
  let errors = '';
  p.stdout.on('data', (d) => (said += String(d)));
  p.stderr.on('data', (d) => (errors += String(d)));
  await once(p, 'close');
  clearTimeout(late);
  return {
    killed: p.signalCode === 'SIGKILL',
    code: p.exitCode,
    said: said.split('\n').filter(Boolean),
    errors,
  };
}

/** Does the work in this many lanes side by side, all of it, and then fails with every failure there was. */
export async function inLanes<T>(
  lanes: number,
  items: readonly T[],
  fn: (item: T) => Promise<void>,
): Promise<void> {
  const left = [...items];
  const failures: string[] = [];
  const lane = async (): Promise<void> => {
    for (let item = left.shift(); item !== undefined; item = left.shift()) {
      try {
        await fn(item);
      } catch (e) {
        const { message, cause } = e as Error;
        failures.push(cause instanceof Error ? `${message}: ${cause.message}` : message);
      }
    }
  };
  await Promise.all(Array.from({ length: lanes }, lane));
  if (failures.length > 0) assert.fail(`${failures.length} failed\n${failures.join('\n')}`);
}

export interface KillCase {
  name: string;
  /** What kills each start, one after the other. After the last one a start goes to the end. */
  faults: string[];
  canLook: boolean;
  /** Looks at the database that the killed daemons left, before the last start. */
  left?: (db: DatabaseSync) => void;
}

/** Kills the daemon as the case says, starts it a last time, and checks what is left. Answers how often it was killed. */
export async function killAndCheck(parent: string, port: string, c: KillCase): Promise<number> {
  const client = c.name.replaceAll(/[^\w]/g, '-');
  const root = join(parent, client, 'data');
  mkdirSync(join(parent, client), { recursive: true });
  const service = serviceAt(port, client);
  await service.setLook(c.canLook);
  const began = Date.now();
  const said: string[] = [];
  let kills = 0;
  try {
    for (const fault of [...c.faults, undefined]) {
      if (fault === undefined) lookAt(join(root, 'xinu.db'), c.left);
      const end = await runDaemon({ root, port, client, began, ...(fault === undefined ? {} : { fault }) });
      said.push(...end.said);
      if (end.killed) kills += 1;
      else assert.equal(end.code, 0, `${end.said.at(-1) ?? ''} ${end.errors}`);
    }
    check(join(root, 'xinu.db'), await service.done(), said, c.canLook);
  } catch (e) {
    throw new Error(`${c.name} (${c.faults.join(', then ')}; look-up ${c.canLook ? 'on' : 'off'})`, {
      cause: e,
    });
  } finally {
    rmSync(join(parent, client), { recursive: true, force: true });
  }
  return kills;
}

function lookAt(path: string, fn: KillCase['left']): void {
  if (fn === undefined) return;
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    fn(db);
  } finally {
    db.close();
  }
}

type Row = Record<string, string | number | null>;

/** The messages that another run has read than the one that the daemon named when it accepted them, or that none has. */
export const notReadAsSaid = (messages: readonly Row[], said: readonly string[]): string[] => {
  const named = said.filter((l) => l.startsWith('accepted ')).map((l) => l.split(' '));
  return messages
    .filter((m) => named.some(([, id, run]) => m['client_op_id'] === id && m['run_id'] !== run))
    .map((m) => String(m['client_op_id']));
};

/** What the cases until now left behind, for the evals. Each of them must stay zero. */
export const left = { cases: 0, doubled: 0, lost: 0 };

function check(path: string, done: { key: string; text: string }[], said: string[], canLook: boolean): void {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const all = (sql: string): Row[] => db.prepare(sql).all() as Row[];
    // No effect twice, neither under one key nor under another.
    const texts = done.map((d) => d.text);
    left.cases += 1;
    left.doubled += texts.length - new Set(texts).size;
    assert.deepEqual(texts, [...new Set(texts)]);
    const keys = new Set(done.map((d) => d.key));
    assert.equal(keys.size, done.length);

    const actions = all('SELECT id, run_id, state, state_reason FROM actions');
    for (const a of actions) {
      const what = `${String(a['id'])} ${String(a['state'])} ${String(a['state_reason'])}`;
      const went = keys.has(String(a['id']));
      const cards = all(`SELECT id FROM cards WHERE kind = 'notice' AND action_id = '${String(a['id'])}'`);
      if (a['state'] === 'confirmed') assert.ok(went, what);
      else if (a['state'] === 'unconfirmed') {
        assert.ok(!canLook, what);
        assert.equal(cards.length, 1, what);
      } else {
        assert.ok(['failed', 'superseded', 'expired', 'refused'].includes(String(a['state'])), what);
        assert.ok(!went, `it went, and the row does not say so: ${what}`);
      }
    }
    const known = new Set(actions.map((a) => a['id']));
    for (const key of keys) assert.ok(known.has(key), `an effect without a row: ${key}`);

    // Every message that was accepted is there once, and was read by a run.
    const messages = all("SELECT client_op_id, run_id FROM messages WHERE role = 'owner'");
    const sent = ['four', 'one', 'three', 'two'];
    assert.deepEqual(messages.map((m) => m['client_op_id']).sort(), sent);
    const runs = all('SELECT id, parent_id, state, needs, lease_owner FROM runs');
    assert.equal(runs.filter((r) => r['parent_id'] === null).length, 4, 'a message sent again makes no run');
    for (const line of said.filter((l) => l.startsWith('accepted ')))
      assert.ok(
        runs.some((r) => r['id'] === line.split(' ')[2]),
        line,
      );
    const strays = notReadAsSaid(messages, said);
    left.lost += sent.filter(
      (id) => strays.includes(id) || !messages.some((m) => m['client_op_id'] === id),
    ).length;
    assert.deepEqual(strays, []);
    for (const r of runs) {
      const unknown = actions.some((a) => a['run_id'] === r['id'] && a['state'] === 'unconfirmed');
      const what = `${String(r['id'])} ${String(r['state'])}`;
      // One that waits on a draft whose send is unknown goes on waiting for the owner.
      if (r['state'] === 'needs_owner') assert.ok(unknown && r['needs'] === 'draft_review', what);
      else {
        assert.ok(!['queued', 'running'].includes(String(r['state'])), what);
        // A look-up may have found out since how it went; the run that ended without knowing stays as it is.
        const lookedUp = actions.some((a) => a['run_id'] === r['id'] && a['state_reason'] === 'lookup');
        if (unknown) assert.equal(r['state'], 'outcome_unknown', what);
        if (r['state'] === 'outcome_unknown') assert.ok(unknown || lookedUp, what);
      }
      assert.equal(r['lease_owner'], null, what);
    }
    assert.deepEqual(all("SELECT id FROM reservations WHERE state = 'held'"), []);
    assert.deepEqual(all('SELECT id FROM leases'), []);
  } finally {
    db.close();
  }
}
