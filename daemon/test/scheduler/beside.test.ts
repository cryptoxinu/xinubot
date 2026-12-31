import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { Reader } from '../../src/engine/rows.ts';
import { overtakenAsks } from '../../src/scheduler/beside.ts';

interface Ask {
  needs: 'approval' | 'question' | 'draft_review' | 'sign_in';
  kind: string;
  body?: object;
  pick?: { goal: object; candidates: object };
  /** Of an approval: what it is for, and whether it is a message. */
  act?: { target: string; digest: string; isMessage?: true };
  /** Of a sign-in: whose. */
  account?: string;
}
const yes = (target: string, digest: string, isMessage?: true): Ask => ({
  ...{ needs: 'approval', kind: 'approval' },
  act: { target, digest, ...(isMessage === undefined ? {} : { isMessage }) },
});
const question = (prompt: string): Ask => ({ needs: 'question', kind: 'question', body: { prompt } });
const files = (request: string): Ask => ({
  ...{ needs: 'question', kind: 'files' },
  body: { request, for: 'work', waits: true },
});

const signIn = (account: string): Ask => ({ needs: 'sign_in', kind: 'none', account });

/** The runs of one automation that wait for the owner, the oldest first. Gives those whose place a newer one takes. */
function waiting(t: { after(fn: () => void): void }, kind: 'cron' | 'event', all: Ask[]): string[] {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE occurrences (id TEXT, bot TEXT, automation TEXT, run_id TEXT, state TEXT, due_at INTEGER);
    CREATE TABLE runs (id TEXT, state TEXT, needs TEXT, wait_ref TEXT);
    CREATE TABLE cards (run_id TEXT, kind TEXT, body TEXT, state TEXT, action_id TEXT);
    CREATE TABLE actions (id TEXT, tool TEXT, operation TEXT, target TEXT, digest TEXT, text_digest TEXT);
    CREATE TABLE find_picks (id TEXT, run_id TEXT, goal TEXT, candidates TEXT)`);
  all.forEach(({ needs, kind: card, body = {}, act, pick, account = null }, n) => {
    const run = `r${n}`;
    db.prepare("INSERT INTO occurrences VALUES (?, 'primary', 'shop', ?, 'running', ?)").run(`o${n}`, run, n);
    db.prepare("INSERT INTO runs VALUES (?, 'needs_owner', ?, ?)").run(run, needs, account);
    const id = act === undefined ? null : `a${n}`;
    const findId = `find-${n}`;
    if (pick !== undefined)
      db.prepare('INSERT INTO find_picks VALUES (?, ?, ?, ?)').run(
        findId,
        run,
        JSON.stringify(pick.goal),
        JSON.stringify(pick.candidates),
      );
    db.prepare("INSERT INTO cards VALUES (?, ?, ?, 'open', ?)").run(
      run,
      card,
      JSON.stringify(pick === undefined ? body : { ...body, findId }),
      id,
    );
    if (act !== undefined)
      db.prepare("INSERT INTO actions VALUES (?, 'outbox', 'send', ?, ?, ?)").run(
        ...([id, act.target, act.digest, act.isMessage === true ? 'words' : null] as const),
      );
  });
  const r = {
    prepare: (sql: string) => ({ all: (p: string[]) => db.prepare(sql).all(...p) }),
  } as unknown as Reader;
  return overtakenAsks(r, () => ({ kind }) as never);
}

test('beside.destination: the same file prompt for another draft, revision or file stays open', (t) => {
  const attach = (draftId: string, rev = 1, ref = 'report'): Ask => ({
    ...files('the report'),
    body: { request: 'the report', for: 'draft', waits: true, candidates: [] },
    pick: {
      goal: { kind: 'draft', draftId, rev, audience: 'same' },
      candidates: { keys: [{ source: 'drive', ref }] },
    },
  });
  const first = attach('a');
  assert.deepEqual(waiting(t, 'cron', [first, attach('b'), attach('a', 2), attach('a', 1, 'notes')]), []);
  assert.deepEqual(waiting(t, 'cron', [first, attach('a')]), ['r0']);
});

test('beside.forms: the same words with other answers or a different form are two questions', (t) => {
  const words = 'Which account?';
  const choose = (option: string): Ask => ({
    ...question(words),
    body: { prompt: words, options: [option], allowFreeText: true },
  });
  const form = (itemKind: string): Ask => ({
    needs: 'question',
    kind: 'secret_form',
    body: { why: words, fields: [{ name: 'code', secret: true }], itemKind },
  });
  assert.deepEqual(waiting(t, 'cron', [choose('Office'), choose('Home'), form('card'), form('login')]), []);
  assert.deepEqual(waiting(t, 'cron', [choose('Home'), choose('Home')]), ['r0']);
});

test('beside.newer: of a clock the last of the same question counts, another one stands beside it, and none goes for want of room', (t) => {
  const mail = (digest: string): Ask => yes('mira', digest, true);
  assert.deepEqual(waiting(t, 'cron', [mail('monday'), mail('tuesday')]), ['r0'], 'the news of today');
  assert.deepEqual(waiting(t, 'cron', [mail('monday'), yes('noah', 'tuesday', true)]), []);
  assert.deepEqual(waiting(t, 'cron', [yes('host', 'one'), yes('host', 'two')]), [], 'two other acts');
  assert.deepEqual(waiting(t, 'cron', [yes('host', 'one'), yes('host', 'one')]), ['r0']);
  assert.deepEqual(waiting(t, 'cron', [question('Which?'), files('the plan')]), [], 'neither is the other');
  assert.deepEqual(waiting(t, 'cron', [files('the plan'), question('Which?'), files('the plan')]), ['r0']);
  assert.deepEqual(waiting(t, 'cron', [{ needs: 'question', kind: 'text' }, question('Which?')]), []);
  assert.deepEqual(waiting(t, 'event', [question('Which?'), question('Which?')]), []);
  assert.deepEqual(waiting(t, 'cron', [signIn('acc_1'), signIn('acc_2'), signIn('acc_1')]), ['r0']);
  assert.deepEqual(waiting(t, 'cron', [signIn('tab_1'), signIn('tab_1')]), [], 'a page of a site is held');
  const many = Array.from({ length: 40 }, (_, n) => question(`Which of ${n}?`));
  for (const kind of ['cron', 'event'] as const) assert.deepEqual(waiting(t, kind, many), []);
});
