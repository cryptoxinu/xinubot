import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { buildBundles } from '../../../tools/src/build.ts';
import { systemClock } from '../../src/clock.ts';
import { documentsModule } from '../../src/documents/module.ts';
import { createLogger } from '../../src/log.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import { dataDir, openDataDir } from '../../src/store/datadir.ts';
import { sha256 } from '../../src/tools/files/hash.ts';
import { ownerRoot } from '../support/folders.ts';
import { sha256 } from '../../src/tools/files/hash.ts';
import { onOneDisk, openFolder } from '../support/open-folder.ts';
import { until } from '../support/model-lab.ts';
import { freePort, program } from '../support/program.ts';
import { quickStore } from '../support/quick-store.ts';
import { ON_MAC } from '../support/sandbox-lab.ts';
import { ScriptedClients } from '../support/scripted-client.ts';
import { ScriptedProvider, type Turn, nothingToKeep } from '../support/scripted-provider/script.ts';
import { wireServer } from '../support/scripted-provider/wire-server.ts';
import { tempRoot } from '../support/temp-store.ts';
import { owner, signed } from '../support/engine-start.ts';
import { putSignIn } from '../support/sign-in.ts';
import { KEY, type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';
import { oneSheet } from '../fixtures/workbooks/book.ts';
import { makePdf } from '../fixtures/workbooks/docs.ts';
import { PlainRunner } from './support/runner.ts';
import { calls, pathIn, seen, sends, then, uses, watch } from './support/talk.ts';
import { onPlain } from '../support/plain-runner.ts';

/** The March orders with a subtotal in the middle of what a careless reader adds up. */
const ORDERS = oneSheet([
  ['Region', 'Month', 'Sum'],
  ['North', 'March', { v: 1200.1, z: '#,##0.00 "€"' }],
  ['North', 'March', { v: 800.25, z: '#,##0.00 "€"' }],
  ['South', 'March', { v: 75, z: '#,##0.00 "€"' }],
  ['Total', null, { v: 2075.35, f: 'SUM(C2:C4)', z: '#,##0.00 "€"' }],
]);
const SUM: JsonObject = {
  table: 'Data!A1:C5',
  totals: 'leave_out',
  where: [{ field: 'Region', op: 'eq', value: 'North' }],
  measures: [{ fn: 'sum', column: 'Sum', as: 'north' }],
};

const ON_ANY = ON_MAC.skip ? { sandbox: new PlainRunner() } : {};
async function started(
  t: TestContext,
  turns: Parameters<typeof wholeDaemon>[1],
  runner?: PlainRunner,
  o: Pick<NonNullable<Parameters<typeof wholeDaemon>[2]>, 'root' | 'spaces' | 'without'> = {},
): Promise<WholeDaemon> {
  const d = await wholeDaemon(t, turns, {
    ...o,
    // The real sandbox where there is one.
    swap: (m, folder) =>
      m.name === 'documents'
        ? runner === undefined
          ? documentsModule({ folder, ...ON_ANY })
          : onPlain((sandbox) => documentsModule({ folder, sandbox }), runner)
        : onOneDisk(m, folder),
  });
  watch(d.script);
  return d;
}
const replies = (d: WholeDaemon): string[] =>
  d
    .rows("SELECT blocks FROM messages WHERE role = 'bot' ORDER BY id")
    .flatMap((m) => (JSON.parse(String(m['blocks'])) as { text?: string }[]).map((b) => b.text ?? ''));
/** What the scripted model says of a result: the figure that stands in it, and nothing that it worked out. */
const saysSum = then((all) => {
  const sums = [...all.matchAll(/"rows":\[\[\{"n":"([\d.]+)"\}\]\]/g)];
  return { events: [{ text: `North made ${sums.at(-1)?.[1] ?? 'nothing'} EUR.` }, { stop: 'end' }] };
});

test('the daemon reads a workbook that comes with a message, and the reply carries the figure that code worked out', async (t) => {
  const d = await started(t, [
    uses('tool_search', { op: 'search', query: 'workbook table sum' }),
    then((all) => calls('sheet', { op: 'describe', source: { path: pathIn(all) } })),
    then((all) => calls('sheet', { op: 'query', source: { path: pathIn(all) }, query: SUM })),
    saysSum,
  ]);
  const runId = await sends(
    d.phone,
    await d.thread(),
    'What did the north make in March?',
    'orders.xlsx',
    ORDERS,
  );
  assert.equal(await d.settled(runId), 'succeeded', d.lines.slice(-8).join(''));
  d.script.check();
  assert.equal(replies(d).at(-1), 'North made 2000.35 EUR.');
  assert.match(seen(), /"totalsLeftOut":\["A5:C5"\]/);
  assert.match(seen(), /"units":\{"north":"EUR"\}/);
  // Nothing of it is in the log, and no copy of the file stays with the parser.
  assert.doesNotMatch(d.lines.join(''), /North|orders\.xlsx|2000\.35/);
  assert.deepEqual(
    d.rows('SELECT kind, name FROM doc_files').map((r) => r['kind']),
    ['xlsx'],
  );

  // The rows of the file are found in the memory by who asks for them, and a purge takes them with the file.
  const words = () =>
    d.host.port('retriever').search({
      ...{
        ctx: d.host.port('spaceContext').of(runId),
        text: 'North March',
        purpose: 'tool',
        kinds: ['document'],
      },
      ...{ limit: 10, maxTokens: 4000 },
    });
  const file = String(d.rows('SELECT id FROM doc_files')[0]?.['id']);
  await until('its entries', () => d.host.port('indexer').has(file));
  const found = (await words()).filter((i) => i.ref.startsWith(`${file}#`));
  assert.match(found.map((i) => i.value).join('\n'), /1,200\.10 €/);
  const purger = d.host.port('purger');
  const all = await purger.gather([file]);
  d.store.tx((tx) => purger.begin(tx, all, false));
  await purger.resume();
  assert.deepEqual([d.rows('SELECT id FROM doc_files'), await words()], [[], []]);
});

test('daemon.purge: what goes in one space stays in the other, and stays while another message has it', async (t) => {
  const fine: Turn = { events: [{ text: 'Fine.' }, { stop: 'end' }] };
  const d = await started(t, () => fine, undefined, { spaces: ['personal', 'work'] });
  // A file gets its entries when it comes while the module is there.
  assert.equal(await d.host.need('documents'), 'ready');
  const pdf = makePdf([[[50, 800, 'The ferry is at nine']]]);
  /** The same file, in a conversation of its own. Gives its message, and what a search in that conversation finds. */
  const comes = async (space: string) => {
    const { thread } = await d.phone.change('POST', '/threads', { bot: 'primary', space });
    const { id } = thread as { id: string };
    const run = await sends(d.phone, id, 'Keep this, please.', 'trip.pdf', pdf);
    assert.equal(await d.settled(run), 'succeeded', d.lines.slice(-8).join(''));
    const finds = async (): Promise<number> => {
      const ctx = d.host.port('spaceContext').of(run);
      const at = { ctx, text: 'ferry', purpose: 'tool' as const, kinds: ['document' as const] };
      return (await d.host.port('retriever').search({ ...at, limit: 10, maxTokens: 4000 })).length;
    };
    const [said] = d.rows("SELECT id FROM messages WHERE thread_id = ? AND role = 'owner'", id);
    return { message: String(said?.['id']), finds };
  };
  const [first, second, work] = [await comes('personal'), await comes('personal'), await comes('work')];
  const known = (): string[] =>
    d.rows('SELECT id, space FROM doc_files ORDER BY space').map((r) => String(r['space']));
  const isDone = (): boolean => d.rows('SELECT 1 FROM doc_files WHERE indexed_tag IS NOT NULL').length === 2;
  await until('the entries', isDone);
  const found = async (): Promise<boolean[]> => [(await second.finds()) > 0, (await work.finds()) > 0];
  assert.deepEqual(
    [known(), await found()],
    [
      ['personal', 'work'],
      [true, true],
    ],
  );

  /** Purges a message. Gives the documents that its card says go with it. */
  const purges = async (at: WholeDaemon, message: string): Promise<number> => {
    const purger = at.host.port('purger');
    const all = await purger.gather([message]);
    at.store.tx((tx) => purger.begin(tx, all, false));
    await purger.resume();
    return all.going.filter((i) => i.kind === 'document').length;
  };
  assert.equal(await purges(d, first.message), 0);
  assert.deepEqual(
    [known(), await found()],
    [
      ['personal', 'work'],
      [true, true],
    ],
  );
  assert.equal(await purges(d, second.message), 1);
  assert.deepEqual([known(), await found()], [['work'], [false, true]]);

  // The same while the module is off: the reference goes, and the words of the file with it.
  await d.stop();
  const off = await started(t, () => fine, undefined, {
    root: d.root,
    without: ['documents', 'file-jobs', 'compose'],
  });
  const left = (): number =>
    off.rows("SELECT id FROM doc_files UNION ALL SELECT id FROM chunks WHERE kind = 'document'").length;
  assert.ok(left() > 1);
  assert.equal(await purges(off, work.message), 1);
  assert.equal(left(), 0);
});

test('daemon.purge: what an account brought goes with it, and what the owner sent stays, with the module on and off', async (t) => {
  const fine: Turn = { events: [{ text: 'Fine.' }, { stop: 'end' }] };
  const on = await started(t, () => fine);
  assert.equal(await on.host.need('documents'), 'ready');
  const names = (d: WholeDaemon): string[] =>
    d.rows('SELECT name FROM doc_files ORDER BY name').map((r) => String(r['name']));
  const pdf = makePdf([[[50, 800, 'The ferry is at nine']]]);
  const run = await sends(on.phone, await on.thread(), 'Keep this, please.', 'trip.pdf', pdf);
  assert.equal(await on.settled(run), 'succeeded', on.lines.slice(-8).join(''));
  await until('its row', () => names(on).length === 1);

  /** A row as a file has it that came with a mail of this account. */
  const cameWith = (d: WholeDaemon, account: string, n: number): void => {
    const labels = { spaces: [], private: true, untrusted: true, privateSources: [`${account}/t7`] };
    const row = [`dfl_${String(n).padStart(26, '0')}`, `blob:${String(n).repeat(64)}`, `mail-${n}.csv`];
    d.store.tx((tx) =>
      tx
        .prepare(
          `INSERT INTO doc_files (id, space, kind, place, name, tag, labels, created_at)
           VALUES (?, 'personal', 'csv', ?, ?, 'x', ?, 0)`,
        )
        .run([...row, JSON.stringify(labels)]),
    );
  };
  const [account, another] = [`acc_${'1'.repeat(26)}`, `acc_${'2'.repeat(26)}`];
  const forgets = async (d: WholeDaemon): Promise<void> => {
    const purger = d.host.port('purger');
    const all = await purger.gather([`from:${account}`]);
    d.store.tx((tx) => purger.begin(tx, all, false));
    await purger.resume();
  };
  cameWith(on, account, 1);
  cameWith(on, another, 2);
  assert.deepEqual(names(on), ['mail-1.csv', 'mail-2.csv', 'trip.pdf']);
  await forgets(on);
  assert.deepEqual(names(on), ['mail-2.csv', 'trip.pdf']);

  await on.stop();
  const off = await started(t, () => fine, undefined, {
    root: on.root,
    without: ['documents', 'file-jobs', 'compose'],
  });
  cameWith(off, account, 3);
  await forgets(off);
  assert.deepEqual(names(off), ['mail-2.csv', 'trip.pdf']);
});

test('the daemon asks before it opens a file in no folder, and reads it after the signed yes', async (t) => {
  const path = join(ownerRoot(t), 'orders.xlsx');
  writeFileSync(path, ORDERS);
  const d = await started(t, [calls('sheet', { op: 'query', source: { path }, query: SUM }), saysSum]);
  const runId = await d.ask(await d.thread(), `What did the north make? It is in ${path}`);
  assert.equal(runId, 'needs_owner', d.lines.slice(-8).join(''));
  const [card] = d.rows("SELECT body FROM cards WHERE kind = 'approval' AND state = 'open'");
  assert.ok(String(card?.['body']).includes(path), 'the card names the file');
  assert.doesNotMatch(seen(), /2000/);
  assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
  assert.equal(replies(d).at(-1), 'North made 2000.35 EUR.');
  assert.deepEqual(d.rows('SELECT id FROM doc_files'), [], 'what was shown once is not remembered');
});

test('daemon.addresses: an address read in a PDF or a sheet goes into a document, and one that the model wrote asks', async (t) => {
  const folder = ownerRoot(t);
  const [shop, hall] = ['https://shop.example/x', 'https://hall.example/hire?day=2'];
  const sheet = join(folder, 'places.xlsx');
  writeFileSync(
    sheet,
    oneSheet([
      ['Place', 'Page', 'Cost'],
      ['Hall', hall, 5],
      ['Barn', 'none', 7],
    ]),
  );
  // The name of a sum comes back in the answer, and is no address that was read.
  const made = 'https://shop.example/x?q=private';
  const sum = { table: 'Data!A1:C3', totals: 'keep', measures: [{ fn: 'sum', column: 'Cost', as: made }] };
  const [good, bad] = [join(folder, 'good.md'), join(folder, 'bad.md')];
  // A new file goes again with Undo. This one stands there already.
  writeFileSync(bad, 'old');
  const writes = (path: string, content: string, more: JsonObject = {}): Turn =>
    uses('files_write', { op: 'write', path, content, ...more });
  const d = await started(t, [
    then((all) => calls('doc', { op: 'read', part: 'text', source: { path: pathIn(all) } })),
    calls('sheet', { op: 'sample', source: { path: sheet }, table: 'Data!A1:C3' }),
    writes(good, `[Shop](${shop}) [Hall](${hall})`),
    calls('sheet', { op: 'query', source: { path: sheet }, query: sum }),
    writes(bad, `[Shop](${made})`, { expectedSha256: sha256(Buffer.from('old')) }),
  ]);
  await openFolder(d, folder);
  const pdf = makePdf([[[50, 800, `The shop is at ${shop} in town`]]]);
  const run = await sends(d.phone, await d.thread(), 'Make a list of the places.', 'offer.pdf', pdf);
  assert.equal(await d.settled(run), 'needs_owner', d.lines.slice(-8).join(''));
  assert.ok(seen().includes(`"columns":["${made}"]`));
  assert.deepEqual([existsSync(good), readFileSync(bad, 'utf8')], [true, 'old']);
});

test('daemon.edit_unseen: an edit that nobody could read again is looked for before the bot hears that it is done', async (t) => {
  const folder = ownerRoot(t);
  const path = join(folder, 'prices.csv');
  const old = 'Item,Price\nTea,4\n';
  writeFileSync(path, old);
  const changes: JsonObject[] = [{ op: 'set', sheet: 'Sheet1', cells: [{ ref: 'B2', value: { n: '5' } }] }];
  const d = await started(t, [
    calls('sheet', { op: 'describe', source: { path } }),
    calls('sheet', { op: 'edit', source: { path }, baseTag: sha256(Buffer.from(old)), changes }),
    { events: [{ text: 'Tea costs 5 now.' }, { stop: 'end' }] },
  ]);
  await openFolder(d, folder);
  const { kept } = d.host.port('fileParts');
  const replace = kept.replace.bind(kept);
  t.mock.method(kept, 'replace', async (c: Parameters<typeof replace>[0]) => {
    await replace(c);
    return 'unseen';
  });
  const state = await d.ask(await d.thread(), 'Tea costs 5 from today.');
  assert.equal(state, 'succeeded', d.lines.slice(-8).join(''));
  assert.match(seen(), /could not be read again/);
  assert.match(seen(), /it was looked up since: it was done/);
  assert.deepEqual(
    d
      .rows("SELECT state, state_reason, receipt_level FROM actions WHERE tool = 'sheet'")
      .map((a) => Object.values(a)),
    [['confirmed', 'lookup', 'read_back']],
  );
  assert.deepEqual(
    d.rows('SELECT state FROM doc_edits').map((r) => r['state']),
    ['settled'],
  );
  d.script.check();
});

test('the daemon answers while a file is read, and a run that is stopped takes its parser along', async (t) => {
  const runner = new PlainRunner();
  const reading = Promise.withResolvers<void>();
  const go = Promise.withResolvers<void>();
  runner.after = () => {
    reading.resolve();
    return go.promise;
  };
  const d = await started(
    t,
    [then((all) => calls('sheet', { op: 'describe', source: { path: pathIn(all) } }))],
    runner,
  );
  const runId = await sends(d.phone, await d.thread(), 'What is in it?', 'orders.xlsx', ORDERS);
  await Promise.race([reading.promise, d.settled(runId)]);
  const [job] = runner.jobs;
  assert.ok(job !== undefined && existsSync(job.folder));
  const from = performance.now();
  assert.equal((await d.phone.raw('GET', '/health')).status, 200);
  assert.ok(performance.now() - from < 5000, 'it does not wait for the file');
  await d.phone.change('POST', `/runs/${runId}/cancel`);
  go.resolve();
  assert.equal(await d.settled(runId), 'cancelled', d.lines.slice(-8).join(''));
  await until('the end of the copy', () => !existsSync(job.folder));
  assert.deepEqual(d.rows('SELECT id FROM doc_files'), []);
});

test(
  'daemon.documents: the daemon as it is built answers `sheet.describe` and reads a PDF, and a parser that breaks leaves it well',
  ON_MAC,
  async (t) => {
    const built = mkdtempSync(join(tmpdir(), 'xinu-built-'));
    t.after(() => rmSync(built, { recursive: true, force: true }));
    await buildBundles({ kind: 'development', outDir: built });
    const root = tempRoot(t);
    const model = { model: 'main', contextTokens: 200_000, maxOutputTokens: 16_000 };
    const script = new ScriptedProvider(
      {
        models: [{ provider: 'fake', ...model, capabilities: ['cache'] }],
        answer: nothingToKeep,
        turns: [
          then((all) => calls('sheet', { op: 'query', source: { path: pathIn(all) }, query: SUM })),
          saysSum,
          then((all) =>
            calls('doc', {
              op: 'read',
              source: { path: /in\/[\w.-]+\.pdf/.exec(all)?.[0] ?? '' },
              part: 'text',
            }),
          ),
          then((all) => ({
            events: [
              { text: all.includes('The ferry is at nine') ? 'At nine.' : 'No idea.' },
              { stop: 'end' },
            ],
          })),
          then((all) =>
            calls('sheet', { op: 'describe', source: { path: /in\/broken[\w.-]*/.exec(all)?.[0] ?? '' } }),
          ),
          { events: [{ text: 'That file is damaged.' }, { stop: 'end' }] },
        ],
      },
      systemClock,
    );
    watch(script);
    const server = await wireServer(t, { script, clock: systemClock, provider: { anthropic: 'fake' } });
    openDataDir(root);
    const redactor = new PatternRedactor();
    const log = createLogger({ write: () => undefined, clock: systemClock, redactor });
    const store = quickStore({ dir: dataDir(root), clock: systemClock, redactor, log });
    store.tx((tx) => {
      putSignIn(tx, {
        ...{ id: '', label: 'A key', slug: 'fake', wire: 'anthropic', model: 'main', role: 'primary' },
        ...{ baseUrl: server.baseUrl('anthropic'), keyName: KEY, store: () => store, clock: systemClock },
      });
      for (const key of ['day', 'month'])
        signed(tx, { kind: 'limit', key, value: { ceilingMicro: 100_000_000 }, at: systemClock.now() });
    });
    store.close();

    // As a crash in the middle of a reading leaves it.
    const jobs = join(root, 'workspaces', '.documents', 'jobs');
    mkdirSync(join(jobs, 'left', 'tmp'), { recursive: true });
    writeFileSync(join(jobs, 'left', 'input'), ORDERS);

    const port = await freePort();
    // A model server on a port of this Mac gets public data only, and the file of an owner is none.
    const flags = ['--import', new URL('../support/vendor-here.ts', import.meta.url).href];
    const p = program(t, root, port, { main: join(built, 'xinud.mjs'), flags });
    p.helper.secrets.set(KEY, 'a-key-of-the-test');
    p.helper.memory.trust(owner);
    await p.says('"step":"work"');
    const phone = await new ScriptedClients(t, { port, clock: systemClock })
      .device('phone')
      .pair(await p.pair());
    const { thread } = await phone.change('POST', '/threads', { bot: 'primary', space: 'personal' });
    const { id } = thread as { id: string };
    const said = async (n: number): Promise<string> => {
      const all = async (): Promise<string[]> => {
        const { events } = (await phone.call('GET', `/threads/${id}/events?limit=200`)) as unknown as {
          events: { type: string; payload: { message?: { role: string; blocks: { text?: string }[] } } }[];
        };
        return events
          .flatMap(({ type, payload: { message: m } }) =>
            type === 'message.created' && m?.role === 'bot' ? m.blocks : [],
          )
          .map((b) => b.text ?? '');
      };
      const end = performance.now() + 60_000;
      for (;;) {
        const now = (await all()).filter((x) => x !== '');
        if (now.length >= n) return now.join('|');
        if (performance.now() > end)
          assert.fail(p.lines.filter((l) => !l.includes('gateway.request')).join('\n'));
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    };
    await sends(phone, id, 'What did the north make?', 'orders.xlsx', ORDERS);
    assert.match(await said(1), /North made 2000\.35 EUR\./);
    await sends(phone, id, 'When is the ferry?', 'trip.pdf', makePdf([[[50, 800, 'The ferry is at nine']]]));
    assert.match(await said(2), /At nine\./);
    await sends(phone, id, 'And this one?', 'broken.xlsx', Buffer.from('PK\u0003\u0004 and no more'));
    assert.match(await said(3), /damaged/);
    script.check();
    assert.match(seen(), /invalid_file: /);
    assert.equal((await phone.raw('GET', '/health')).status, 200);
    assert.deepEqual(readdirSync(jobs), []);
  },
);
