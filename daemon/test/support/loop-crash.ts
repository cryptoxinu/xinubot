import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { type Done, serviceAt } from './counting-service.ts';

// Starts and kills the daemon of `loop-child.ts`, and checks what is left of its work.

const CHILD = join(import.meta.dirname, 'loop-child.ts');
/** The daemons mostly wait, so there may be more of them than processors are free. */
export const LANES = 10;
/** Only for one that hangs without a turn to say so; the child finds the rest itself. */
const LONGEST_MS = 60_000;
const MESSAGES = ['more', 'one', 'rule', 'three', 'two'];
const SENDS = ['more-a', 'one-c', 'one-d', 'three-a', 'three-b', 'three-d', 'two-b', 'two-e'];
const NOTES = ['two-a', 'two-d'];

export interface Case {
  name: string;
  /** What kills each start: a write to the database, such as `before 40`, or a fault point, such as `*:30`. */
  faults: string[];
  canLook: boolean;
  /** The calls that the last start begins too late, each once. */
  late?: string[];
  /** For every start: after how many steps a leg is over, when that is not the usual number. */
  legSteps?: number;
}
export interface Ended {
  killed: boolean;
  code: number | null;
  said: string[];
  errors: string;
}

export async function run(
  root: string,
  args: string[],
  fault: string | null,
  more: NodeJS.ProcessEnv = {},
): Promise<Ended> {
  const env: NodeJS.ProcessEnv = { ...process.env, ...more };
  for (const k of ['NODE_TEST_CONTEXT', 'XINU_FAULT', 'XINU_CHILD_WRITE']) delete env[k];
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

/** The message whose plan has this call, such as `one` for `one-c`. */
const messageOf = (text: string): string => text.replace(/-\w+$/, '');

/** What was seen of the daemons from outside. */
export interface Seen {
  done: Done[];
  said: string[];
  canLook: boolean;
  kills: number;
}
/** What the killed daemons and the last one have left. */
export function check(
  path: string,
  { done, said, canLook, kills }: Seen,
  also?: (db: DatabaseSync, said: string[]) => void,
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
    /** The runs that a limit of the engine has ended early. Only what their own messages ask for may be missing. */
    const cut = new Set<unknown>();
    for (const r of all(
      `SELECT id, state, lease_owner, (SELECT group_concat(payload, ' ') FROM events WHERE type = 'run.state'
         AND json_extract(payload, '$.runId') = runs.id) AS told,
         (SELECT count(*) FROM steps s WHERE s.run_id = runs.id AND s.kind = 'tool' AND s.status = 'failed'
           AND NOT EXISTS (SELECT 1 FROM actions a WHERE a.step_id = s.id AND a.state <> 'superseded')) AS late FROM runs`,
    )) {
      // Two kills at one call, or one and too little time for the next, make it the third in a row: a limit of the engine.
      const third = kills + Number(r['late']) > 1 && String(r['told']).includes('repeated_call');
      if (third) cut.add(r['id']);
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
    const isCut = (message: string): boolean =>
      messages.some((m) => m['client_op_id'] === message && cut.has(m['run_id']));
    // Each message reached the model, apart from what became of the calls it asks for. Code answers `rule`.
    for (const text of MESSAGES.filter((m) => m !== 'rule'))
      assert.ok(said.includes(`read ${text}`) || isCut(text), `no model has read ${text}`);
    // Each send went out, or the model was told that nobody knows, and did not try again (rule 24).
    for (const text of SENDS) {
      const of = actions.filter((a) => a['text'] === text);
      const unsure =
        of.some((a) => a['state'] === 'unconfirmed' || a['state_reason'] === 'lookup') ||
        said.includes(`unknown ${text}`);
      assert.ok(texts.includes(text) || unsure || isCut(messageOf(text)), `${text}: ${JSON.stringify(of)}`);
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
    // The last answer is there once for each run of a model that ended well, and never twice for any other.
    const replies = all(
      `SELECT r.id, r.state, r.handled_by, (SELECT count(*) FROM messages b WHERE b.run_id = r.id AND b.role = 'bot'
         AND b.blocks LIKE '%All is done.%') AS n FROM runs r`,
    );
    for (const r of replies) {
      const isOwed = r['state'] === 'succeeded' && r['handled_by'] === null;
      assert.ok(r['n'] === 1 || (r['n'] === 0 && !isOwed), `last answers: ${JSON.stringify(r)}`);
    }
    // An answer that reached its limit goes on, whenever the daemon went down between its two parts.
    const parts = all(
      `SELECT (SELECT count(*) FROM messages b WHERE b.run_id = r.id AND b.role = 'bot' AND b.blocks LIKE '%Nearly done,%') AS first,
         (SELECT count(*) FROM messages b WHERE b.run_id = r.id AND b.role = 'bot' AND b.blocks LIKE '%All is done.%') AS rest
       FROM messages m JOIN runs r ON r.id = m.run_id WHERE m.client_op_id = 'two' AND r.state = 'succeeded'`,
    );
    for (const p of parts) assert.deepEqual({ ...p }, { first: 1, rest: 1 });
    also?.(db, said);
  } finally {
    db.close();
  }
}

const legEnv = (steps?: number): NodeJS.ProcessEnv =>
  steps === undefined ? {} : { XINU_CHILD_LEG_STEPS: String(steps) };

/** Kills the daemon as the case says, starts it a last time, and checks what is left. Answers each start. */
export async function killed(
  parent: string,
  port: string,
  c: Case,
  also?: (db: DatabaseSync, said: string[]) => void,
): Promise<Ended[]> {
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
      const end = await run(root, [port, client, began], fault, {
        ...(fault === null && c.late !== undefined ? { XINU_CHILD_LATE: c.late.join(' ') } : {}),
        ...legEnv(c.legSteps),
      });
      said.push(...end.said);
      starts.push(end);
      if (!end.killed) assert.equal(end.code, 0, `${end.said.at(-1) ?? ''} ${end.errors.slice(-2_000)}`);
    }
    const kills = starts.filter((s) => s.killed).length;
    check(join(root, 'xinu.db'), { done: await service.done(), said, canLook: c.canLook, kills }, also);
  } catch (e) {
    const how = `${c.faults.join(', then ')}; look-up ${c.canLook ? 'on' : 'off'}`;
    throw new Error(`${c.name} (${how})`, { cause: e });
  } finally {
    rmSync(join(parent, client), { recursive: true, force: true });
  }
  return starts;
}

/** A start that nobody kills: what it writes and passes, and that all of the work is done. */
export async function whole(
  parent: string,
  port: string,
  legSteps?: number,
): Promise<(what: string) => number> {
  mkdirSync(join(parent, 'first'), { recursive: true });
  const args = [port, 'first', String(Date.now())];
  const end = await run(join(parent, 'first/data'), args, null, legEnv(legSteps));
  const done = (await serviceAt(port, 'first').done()).map((d) => d.text).sort();
  assert.deepEqual(
    done,
    [...SENDS, ...NOTES].sort(),
    `without a kill all is done: ${end.errors.slice(-2_000)}`,
  );
  return (what) => Number(end.said.find((l) => l.startsWith(`${what} `))?.split(' ')[1]);
}
