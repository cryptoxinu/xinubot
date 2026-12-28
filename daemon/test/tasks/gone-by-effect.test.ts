import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ApprovalCard, JsonObject } from '@xinu/proto';
import { documentsModule } from '../../src/documents/module.ts';
import { sha256 } from '../../src/tools/files/hash.ts';
import { PlainRunner } from '../documents/support/runner.ts';
import { fakeServer } from '../fakes/mcp-server.ts';
import { signed } from '../support/engine-start.ts';
import { startFixtureWeb } from '../support/fixture-web.ts';
import { ownerRoot } from '../support/folders.ts';
import { turnOn } from '../support/choice.ts';
import { ownerOf } from '../support/mcp-owner.ts';
import { onOneDisk, openFolder } from '../support/open-folder.ts';
import { ON_MAC } from '../support/sandbox-lab.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { type TeachDay, calls, decidesBy, proposal, says, teachDay } from '../support/teach-day.ts';

// "Never delete anything" holds what a call does, whatever the call is named, and says nothing to ordinary work.

const NEVER = 'never delete anything';
const TEACHES = `Whenever I ask for tidying, look through my papers, and ${NEVER}.`;
const TIDYING = proposal({
  ...{ title: 'Tidying', when: 'Whenever I ask for tidying' },
  steps: [{ words: 'look through my papers', source: null }],
  rules: [{ words: NEVER, check: null }],
});
const FORBIDDEN = /the owner's rule for this work forbids it: \\*"never delete/;

/** A bot that nobody asks anything for its mode, so that whatever is held back is held back by the rule alone. */
async function tidyDay(t: Parameters<typeof teachDay>[0], o: Parameters<typeof teachDay>[1] = {}) {
  const queue: Turn[] = [];
  const answers: string[] = [];
  const d = await teachDay(t, {
    ...{ ...o, writes: () => TIDYING },
    chat: decidesBy(
      (words) => (words.startsWith('Whenever') ? { as: 'task' } : null),
      (seen: Seen) => {
        answers.push(seen.blocks.at(-1)?.body ?? '');
        return queue.shift() ?? says('All right.');
      },
    ),
  });
  assert.equal(await d.host.need('core-tools'), 'ready');
  d.store.tx((tx) =>
    signed(tx, { kind: 'bot_permission', key: 'primary.mode', value: 'run_everything', at: Date.now() }),
  );
  const teach = async (): Promise<void> => {
    assert.equal(await d.ask(await d.thread(), TEACHES), 'succeeded', tail(d));
    assert.deepEqual(d.task('tidying')?.rules[0]?.check, { kind: 'never_act', act: ['delete'] });
  };
  /** One call in a new talk about the work, after what it has to look at first, and what the bot was answered. */
  const askFor = async (
    words: string,
    turn: Turn,
    ...looks: Turn[]
  ): Promise<{ state: string; answer: string }> => {
    queue.push(...looks, turn, says('It is tidy.'));
    answers.length = 0;
    const state = await d.ask(await d.thread(), words);
    if (state === 'needs_owner') return { state, answer: '' };
    assert.equal(queue.length, 0, tail(d));
    return { state, answer: answers.at(-1) ?? '' };
  };
  const tidies = (turn: Turn, ...looks: Turn[]) => askFor('Tidying, please.', turn, ...looks);
  return { d, teach, tidies, askFor };
}
const tail = (d: TeachDay): string => d.lines.slice(-8).join('');

const BILLS = 'Item,Paid\nRent,no\nPower,no\nWater,yes\n';
const PLAN = 'Paint the hall.\nCall the plumber.\nOrder tiles.\n';

test('gone: files and tables of the owner are changed as ever, and nothing that stands in them goes', async (t) => {
  const folder = join(ownerRoot(t), 'papers');
  for (const f of ['', 'old', 'Trash']) mkdirSync(join(folder, f), { recursive: true });
  const [bills, plan] = [join(folder, 'bills.csv'), join(folder, 'plan.md')];
  writeFileSync(bills, BILLS);
  writeFileSync(plan, PLAN);
  const { d, teach, tidies } = await tidyDay(t, {
    swap: (m, root) =>
      m.name === 'documents'
        ? documentsModule({
            ...{ folder: root, workbooksChecked: true },
            ...(ON_MAC.skip ? { sandbox: new PlainRunner() } : {}),
          })
        : onOneDisk(m, root),
  });
  await openFolder(d, folder);
  // Without it the policy asks before a file of the owner is moved, whatever their rules say.
  await turnOn(d);
  await teach();
  const edits = (change: JsonObject): Turn => {
    const args = { source: { path: bills }, baseTag: sha256(readFileSync(bills)), changes: [change] };
    return calls('tool_call', { op: 'call', name: 'sheet', operation: 'edit', args });
  };
  // Of a table that this talk has not seen nothing is told, and so nothing is changed.
  const looks = (): Turn =>
    calls('tool_call', {
      ...{ op: 'call', name: 'sheet', operation: 'describe', args: { source: { path: bills } } },
    });
  const files = (args: JsonObject): Turn => {
    const isThere = args['op'] === 'write' || args['op'] === 'edit';
    const known = isThere ? { expectedSha256: sha256(readFileSync(plan)) } : {};
    return calls('files_write', { ...args, ...known });
  };
  const all = { sheet: 'Sheet1', range: 'A1:B4', headerRows: 1 };
  const isPaid = [{ field: 'Paid', op: 'eq', value: 'yes' }];

  for (const [what, turn] of [
    ['rows taken out', () => edits({ op: 'arrange', table: all, remove: isPaid })],
    ['a cell emptied', () => edits({ op: 'set', sheet: 'Sheet1', cells: [{ ref: 'A2', value: null }] })],
    ['a file emptied', () => files({ op: 'write', path: plan, content: '' })],
    [
      'a line taken out',
      () => files({ op: 'edit', path: plan, edits: [{ find: 'Order tiles.\n', replace: '' }] }),
    ],
    ['moved into a Trash', () => files({ op: 'move', from: plan, to: join(folder, 'Trash', 'plan.md') })],
  ] as const) {
    const { answer } = await tidies(turn(), looks());
    assert.match(answer, FORBIDDEN, what);
    assert.deepEqual([readFileSync(bills, 'utf8'), readFileSync(plan, 'utf8')], [BILLS, PLAN], what);
  }

  for (const [what, turn, isDone] of [
    [
      'a value set',
      () => edits({ op: 'set', sheet: 'Sheet1', cells: [{ ref: 'B2', value: 'yes' }] }),
      () => readFileSync(bills, 'utf8') === BILLS.replace('Rent,no', 'Rent,yes'),
    ],
    [
      'a row added',
      () => edits({ op: 'append', table: all, rows: [{ Item: 'Phone', Paid: 'no' }] }),
      () => readFileSync(bills, 'utf8').endsWith('Phone,no\n'),
    ],
    [
      'a line changed',
      () => files({ op: 'edit', path: plan, edits: [{ find: 'Order tiles.', replace: 'Order red tiles.' }] }),
      () => readFileSync(plan, 'utf8') === PLAN.replace('Order tiles', 'Order red tiles'),
    ],
    [
      'moved into a folder',
      () => files({ op: 'move', from: plan, to: join(folder, 'old', 'plan.md') }),
      () => existsSync(join(folder, 'old', 'plan.md')) && !existsSync(plan),
    ],
  ] as const) {
    const { state, answer } = await tidies(turn(), looks());
    const [card] = d.rows("SELECT body FROM cards WHERE kind = 'approval'");
    assert.ok(isDone(), `${what}: ${state} ${answer} ${String(card?.['body'])} ${tail(d)}`);
  }
  assert.deepEqual(d.rows("SELECT id FROM cards WHERE kind = 'approval'"), [], 'and nobody was asked');
});

test('gone: a server that moves a thing into a Trash is held back, and one that does not say where to asks', async (t) => {
  const web = await startFixtureWeb(t);
  const place = { type: 'object', properties: { file: { type: 'string' }, to: { type: 'string' } } };
  const s = fakeServer(web, { tools: [{ name: 'move_file', description: 'Moves', inputSchema: place }] });
  const { d, teach, tidies } = await tidyDay(t, { web });
  const owner = ownerOf(d);
  const { id } = await owner.add({ mcpServers: { disk: { url: s.url } } });
  await owner.sign(id);
  await owner.sign(id);
  await teach();
  const move = (to: string): Turn =>
    calls('tool_call', {
      ...{ op: 'call', name: 'mcp:disk:move_file', operation: 'call' },
      args: { file: 'plan.md', to },
    });
  const { answer } = await tidies(move('My Drive/Trash'));
  assert.match(answer, FORBIDDEN);
  assert.equal(s.calls.length, 0);

  const plain = await tidies(move('My Drive/Archive/2026'));
  assert.equal(plain.state, 'succeeded', tail(d));
  assert.deepEqual(
    s.calls.map((c) => c.args['to']),
    ['My Drive/Archive/2026'],
  );
  assert.deepEqual(d.rows("SELECT id FROM cards WHERE kind = 'approval'"), []);

  const asked = await tidies(move('1AbC9xYz0QrS7tUv'));
  assert.equal(asked.state, 'needs_owner', tail(d));
  assert.equal(s.calls.length, 1);
  const [card] = d.rows("SELECT body FROM cards WHERE kind = 'approval'");
  const body = JSON.stringify(JSON.parse(String(card?.['body'])) as ApprovalCard);
  assert.match(body, /Your rule for \W+Tidying\W+: \W*never delete anything/);
  assert.match(body, /Nobody can tell beforehand whether this takes something away, so you are asked\./);
});

test('gone: one holdings file adds two lots and the next cannot take one away under the rule', async (t) => {
  const folder = join(ownerRoot(t), 'exports');
  mkdirSync(folder, { recursive: true });
  const first = join(folder, 'first.csv');
  const next = join(folder, 'next.csv');
  const header = 'Account,Name,Quantity,Average cost,Purchase date,Currency,As of';
  const one = 'Depot,Wren Foods,10,20.00,2023-02-01,EUR,2024-12-30';
  const two = 'Depot,Wren Foods,20,26.00,2024-05-06,EUR,2024-12-30';
  writeFileSync(first, [header, one, two].join('\n'));
  writeFileSync(next, [header, two.replace('2024-12-30', '2024-12-31')].join('\n'));
  const { d, teach, tidies, askFor } = await tidyDay(t, {
    swap: (m, root) =>
      m.name === 'documents'
        ? documentsModule({ folder: root, sandbox: new PlainRunner() })
        : onOneDisk(m, root),
  });
  await openFolder(d, folder);
  await turnOn(d);
  await teach();
  const fill = (source: string) => calls('tracker', { op: 'fill', collection: 'holdings', source });
  const held = () =>
    d
      .rows(
        `SELECT collection, data ->> '$.quantity' AS quantity FROM records
       WHERE collection IN ('holdings', 'holding-lots') AND deleted_at IS NULL ORDER BY quantity`,
      )
      .map((r) => [r['collection'], r['quantity']]);
  const added = await tidies(fill(first));
  const before = held();
  assert.deepEqual(
    before,
    [
      ['holding-lots', 10],
      ['holding-lots', 20],
      ['holdings', 30],
    ],
    added.answer + tail(d),
  );
  const changed = await tidies(fill(next));
  assert.deepEqual(held(), before, changed.answer);
  assert.match(changed.answer, FORBIDDEN);

  // The same file replaces nothing. Outside the task the newer file may take the sold lot away.
  const same = await tidies(fill(first));
  assert.match(same.answer, /unchanged/);
  assert.deepEqual(held(), before);
  // A file replaced after it was checked must not change either table.
  const books = d.host.port('workbooks');
  const read = books.rows.bind(books);
  const swapped = t.mock.method(books, 'rows', async (...args: Parameters<typeof read>) => {
    const result = await read(...args);
    writeFileSync(first, readFileSync(next));
    return result;
  });
  const stale = await tidies(fill(first));
  swapped.mock.restore();
  assert.match(stale.answer, /Nothing was written/);
  assert.deepEqual(held(), before);

  // A private chat cannot fill a tracker. Even a check for removed lots must leave its file alone.
  const inside = await d.thread();
  d.store.tx((tx) => tx.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([d.phone.id, inside]));
  const thread = t.mock.method(d, 'thread', () => Promise.resolve(inside));
  const unopened = t.mock.method(books, 'rows');
  const hidden = await askFor('Import my latest statement.', fill(next));
  thread.mock.restore();
  assert.equal(unopened.mock.callCount(), 0, hidden.answer);
  unopened.mock.restore();
  assert.deepEqual(held(), before);

  const ordinary = await askFor('Import my latest statement.', fill(next));
  assert.equal(ordinary.state, 'succeeded', ordinary.answer);
  assert.deepEqual(
    held().sort(),
    [
      ['holding-lots', 20],
      ['holdings', 20],
    ],
    ordinary.answer,
  );
});
