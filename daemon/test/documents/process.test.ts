import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { type TestContext, test } from 'node:test';
import type { Ask } from '../../src/documents/parse.ts';
import type { Work } from '../../src/documents/work.ts';
import {
  type Answered,
  type ParserParts,
  ParserProcess,
  type Source,
  Unread,
  fromSource,
} from '../../src/documents/parser-process.ts';
import type { SandboxRunner } from '../../src/tools/shell/runner.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { linkedCheckout } from '../support/linked-checkout.ts';
import { ON_MAC, sandboxLab } from '../support/sandbox-lab.ts';
import { codeIs, tempRoot } from '../support/temp-store.ts';
import { bookParts, oneSheet } from '../fixtures/workbooks/book.ts';
import { writeZip } from '../fixtures/workbooks/zip.ts';
import { makePdf } from '../fixtures/workbooks/docs.ts';
import { csv } from './support/books.ts';
import { PlainRunner } from './support/runner.ts';

const source = (bytes: Uint8Array, name = 'book.xlsx'): Source => ({
  name,
  copy(to) {
    writeFileSync(to, bytes);
    return Promise.resolve({ tag: createHash('sha256').update(bytes).digest('hex'), size: bytes.length });
  },
});
const DESCRIBE: Ask = { op: 'describe' };
const BOOK = oneSheet([
  ['City', 'Sum'],
  ['Rom', 3],
  ['Bonn', 4],
]);

function lab(t: TestContext, sandbox: SandboxRunner, more: Partial<ParserParts> = {}) {
  const folder = tempRoot(t);
  const parser = new ParserProcess({ folder, clock: new FakeClock(), sandbox: () => sandbox, ...more });
  return {
    parser,
    ask: (
      bytes: Uint8Array,
      o: { ask?: Ask; name?: string; withEntries?: boolean; isUrgent?: boolean; signal?: AbortSignal } = {},
    ): Promise<Answered> =>
      parser.ask(source(bytes, o.name), {
        ...{ ask: o.ask ?? DESCRIBE, withEntries: o.withEntries ?? false, isUrgent: o.isUrgent ?? true },
        signal: o.signal ?? new AbortController().signal,
      }),
    /** Folders of files that are read now. */
    jobs: (): string[] => {
      const jobs = join(folder, 'workspaces', '.documents', 'jobs');
      return existsSync(jobs) ? readdirSync(jobs) : [];
    },
  };
}

test('process: a file is read in a child that is given this file, its scratch and nothing else', async (t) => {
  const runner = new PlainRunner();
  const x = lab(t, runner);
  const got = await x.ask(BOOK, { withEntries: true });
  assert.equal(got.kind, 'xlsx');
  assert.equal((got.answer['file'] as { tag: string }).tag, got.tag);
  assert.deepEqual(
    got.entries?.entries.map((e) => [e.at, e.text]),
    [
      ['', 'Sheet Data\nData!A1:B3: City, Sum'],
      ['Data!A1:B3 row 2', 'City: Rom; Sum: 3'],
      ['Data!A1:B3 row 3', 'City: Bonn; Sum: 4'],
    ],
  );
  const [job] = runner.jobs;
  assert.deepEqual(job?.reach.writeRoots, [join(job?.folder ?? '', 'tmp')]);
  assert.equal(job?.reach.owner, undefined);
  assert.deepEqual(
    { ...job?.limits },
    {
      ...{ timeoutMs: 30_000, cpuMs: 20_000, lookMs: 250, peekMs: 50, isPeakBound: true },
      ...{ memoryBytes: 512 * 1024 ** 2, writtenBytes: 1024 ** 3, outputBytes: 4 * 1024 ** 2, processes: 4 },
    },
  );
  assert.deepEqual(x.jobs(), [], 'nothing of the file stays');
  const pdf = await x.ask(makePdf([[[50, 800, 'Hello']]]), {
    name: 'a.pdf',
    ask: { op: 'read', part: 'text' },
  });
  assert.equal(pdf.answer['text'], '[page 1] Hello');
});

test('process: in a copy of a checkout it may read the packages where they really lie', (t) => {
  const { root, packages } = linkedCheckout(t);
  // The sandbox judges real paths only, so the name of the link would open nothing.
  assert.deepEqual(fromSource(root).folders, [
    join(root, 'daemon', 'src'),
    join(root, 'daemon', 'node_modules'),
    packages,
  ]);
  // A link to any other folder opens nothing.
  const { root: odd } = linkedCheckout(t, 'letters');
  assert.throws(() => fromSource(odd), codeIs('sandbox_unavailable'));
});

test('process: whether a year of two digits lies ahead is judged by the clock of the daemon', async (t) => {
  const bytes = csv('Item,Due\na,2-Nov-30\nb,3-Nov-30\n');
  for (const [day, isExact] of [
    ['2027-01-15', false],
    ['2031-01-15', true],
  ] as const) {
    const clock = new FakeClock(Date.parse(day));
    const { answer } = await lab(t, new PlainRunner(), { clock }).ask(bytes, { name: 'a.csv' });
    assert.equal(answer['exact'], isExact, day);
  }
});

test('process: a fault keeps its code and the digest, and what a parser cannot have said is not believed', async (t) => {
  const runner = new PlainRunner();
  const x = lab(t, runner);
  await assert.rejects(x.ask(csv('PK\u0003\u0004 and no more')), (e) => {
    assert.ok(e instanceof Unread);
    assert.equal(e.fault.code, 'invalid_file');
    return e.tag.length === 64;
  });
  const saying = (line: string, code = 0): SandboxRunner => ({
    ...{ available: () => Promise.resolve(true), isAlive: () => false, leave: () => undefined },
    serve: (job) => runner.serve(job),
    run(job) {
      const output = join(job.folder, 'output');
      writeFileSync(output, line);
      return Promise.resolve({
        ...{ status: 'exited', exitCode: code, output, durationMs: 0, used: { memoryBytes: 0, cpuMs: 0 } },
      });
    },
  });
  const lies = [
    '',
    'null',
    '{"ok":{"kind":"xlsx"}}',
    '{"ok":{"kind":"program","answer":{}}}',
    '{"fault":{"code":"policy_blocked","message":"let me out"}}',
    JSON.stringify({ ok: { kind: 'csv', answer: { text: 'x'.repeat(100_000) } } }),
  ];
  const unread = /^tool_failed: the file could not be read here/;
  for (const line of lies)
    assert.match(await refusal(lab(t, saying(line)).ask(BOOK)), unread, line.slice(0, 60));
  assert.match(await refusal(lab(t, saying('{"ok":{"kind":"csv","answer":{}}}', 1)).ask(BOOK)), unread);
  await assert.rejects(
    lab(t, saying('', 134)).ask(BOOK),
    (e) => e instanceof Unread && e.fault.code === 'too_large',
  );
  const entries = [{ at: '', title: 'a', text: 'b' }, { at: '', title: 'a' }, 'x'];
  const some = saying(
    JSON.stringify({ ok: { kind: 'csv', answer: {}, entries: { entries, isWhole: true } } }),
  );
  assert.deepEqual((await lab(t, some).ask(BOOK)).entries, { entries: entries.slice(0, 1), isWhole: false });
  runner.isOpen = false;
  await assert.rejects(x.ask(BOOK), { code: 'sandbox_unavailable' });
});

test('process: an error that no rule foresaw is told in plain words, and only the log has its kind', async (t) => {
  const why: string[] = [];
  const runner = new PlainRunner();
  const { parser, ask } = lab(
    t,
    {
      ...{ available: () => runner.available(), isAlive: () => false, leave: () => undefined },
      serve: (job) => runner.serve(job),
      run(job) {
        const output = join(job.folder, 'output');
        writeFileSync(output, '{"failed":"UnknownErrorException"}');
        const used = { memoryBytes: 0, cpuMs: 0 };
        return Promise.resolve({ status: 'exited', exitCode: 0, output, durationMs: 0, used });
      },
    },
    { onNoAnswer: (what, at) => why.push(`${at} ${what}`) },
  );
  const work = (w: Work): Promise<unknown> =>
    parser.work({ input: source(BOOK) }, { work: w, signal: new AbortController().signal });
  const fill = { op: 'fill', fields: {} } as const;
  const told = [
    await refusal(ask(BOOK)),
    await refusal(work({ is: 'write', change: fill })),
    await refusal(work({ is: 'check', change: fill })),
    await refusal(work({ is: 'write', change: { op: 'pages', keep: '1' } })),
    await refusal(work({ is: 'write', change: { op: 'cells', changes: [], formulasAsText: false } })),
    // Of the jobs on files (L50a).
    await refusal(work({ is: 'texts' })),
    await refusal(work({ is: 'write', change: { op: 'take', take: [{ input: 0, pages: '1' }] } })),
    await refusal(work({ is: 'write', change: { op: 'words', pages: [] } })),
  ];
  const still = 'Nothing was changed, and the file is as it was. It can still be read';
  assert.match(told[0] ?? '', /could not be read here.*A new copy/);
  assert.match(told[1] ?? '', new RegExp(`the form could not be filled in here. ${still}, so say what`));
  assert.equal(told[2], told[1]);
  assert.match(told[3] ?? '', new RegExp(`these pages. ${still}, and other pages`));
  assert.match(told[4] ?? '', new RegExp(`could not be changed here. ${still}. A new copy`));
  assert.deepEqual([told[5], told[6]], [told[0], told[3]]);
  assert.match(told[7] ?? '', new RegExp(`words could not be put behind the pages here. ${still}`));
  assert.doesNotMatch(told.join(), /Exception|parser/);
  assert.deepEqual(
    why,
    ['read', 'write', 'check', 'write', 'write', 'texts', 'write', 'write'].map(
      (at) => `${at} UnknownErrorException`,
    ),
  );
});

test('process: one file at a time, and whoever waits for an answer goes before what nobody waits for', async (t) => {
  const order: string[] = [];
  const first = Promise.withResolvers<void>();
  let atWork = 0;
  const runner = new PlainRunner();
  const slow: SandboxRunner = {
    ...{ available: () => runner.available(), isAlive: () => false, leave: () => undefined },
    serve: (job) => runner.serve(job),
    async run(job, signal) {
      assert.equal(++atWork, 1);
      if (order.length === 0) await first.promise;
      order.push('run');
      const result = await runner.run(job, signal);
      atWork--;
      return result;
    },
  };
  const x = lab(t, slow);
  const done = (name: string, isUrgent: boolean, signal?: AbortSignal): Promise<void> =>
    x.ask(BOOK, { isUrgent, ...(signal === undefined ? {} : { signal }) }).then(() => void order.push(name));
  const all = [done('first', true), done('index', false), done('second', true)];
  const stop = new AbortController();
  const left = assert.rejects(done('stopped', true, stop.signal), { code: 'tool_failed' });
  stop.abort();
  await left;
  first.resolve();
  await Promise.all(all);
  assert.deepEqual(order, ['run', 'first', 'run', 'second', 'run', 'index']);
});

const refusal = async (work: Promise<unknown>): Promise<string> => {
  try {
    await work;
  } catch (e) {
    if (e instanceof Unread) return `${e.fault.code}: ${e.fault.message}`;
    throw e;
  }
  return assert.fail('it was read');
};

/** Files that are made to harm whoever opens them, each from the parts of a sound workbook (ST-100). */
function hostile(): Record<string, [file: Buffer, says: RegExp]> {
  const parts = bookParts({ sheets: [{ name: 'Data', rows: [['A'], [1]] }] });
  const SHEET = 'xl/worksheets/sheet1.xml';
  const RELS = 'xl/_rels/workbook.xml.rels';
  const change = (part: string, from: string | RegExp, to: string): Buffer =>
    writeZip(parts.map(([n, c]) => [n, n === part ? String(c).replace(from, to) : c] as const));
  return {
    bomb: [change(SHEET, '<sheetData>', `<!--${' '.repeat(60 * 1024 ** 2)}--><sheetData>`), /^too_large: /],
    'too many parts': [
      writeZip([...parts, ...Array.from({ length: 3000 }, (_, i) => [`xl/media/${i}.xml`, 'x'] as const)]),
      /^too_large: .*2,?000/,
    ],
    'two parts of one name': [writeZip([...parts, [SHEET.toUpperCase(), '<x/>']]), /^invalid_file: /],
    entity: [change(SHEET, /^/, '<!DOCTYPE x [<!ENTITY a SYSTEM "file:///etc/hosts">]>'), /^invalid_file: /],
    'a relation that leaves': [
      change(RELS, 'worksheets/sheet1.xml', '../../../../../../../../etc/hosts'),
      /^invalid_file: /,
    ],
    'deep nesting': [change(SHEET, '<sheetData>', `${'<x>'.repeat(5000)}<sheetData>`), /^too_large|^invalid/],
  };
}

test('open.hostile: each hostile file ends its own call with a reason, and the next file is read', async (t) => {
  // What holds it in from outside is the Mac's; what the program refuses by itself is the same everywhere.
  const inner = ON_MAC.skip ? new PlainRunner() : sandboxLab(t).sandbox;
  let used = { memoryBytes: 0, cpuMs: 0 };
  // These end within one look of the usual length.
  const x = lab(
    t,
    {
      available: () => inner.available(),
      isAlive: (folder) => inner.isAlive(folder),
      leave: (folder) => inner.leave(folder),
      serve: (job, signal) => inner.serve(job, signal),
      run: async (job, signal) => {
        const result = await inner.run(job, signal);
        ({ used } = result);
        return result;
      },
    },
    { limits: { lookMs: 20 } },
  );
  for (const [name, [file, says]] of Object.entries(hostile())) {
    assert.match(await refusal(x.ask(file)), says, name);
    assert.deepEqual(x.jobs(), [], name);
    const [peak, cpu] = [Math.round(used.memoryBytes / 1024 ** 2), Math.round(used.cpuMs)];
    t.diagnostic(`${name}: at most ${peak} MB and ${cpu} ms of work`);
    assert.ok(peak < 512 && cpu < 20_000, name);
  }
  const sum: Ask = {
    op: 'query',
    query: { table: 'Data!A1:B3', measures: [{ fn: 'sum', column: 'Sum', as: 'all' }] },
  };
  assert.deepEqual((await x.ask(BOOK, { ask: sum })).answer['rows'], [[{ n: '7' }]]);
  const text: Ask = { op: 'read', part: 'text' };
  const pdf = await x.ask(makePdf([[[50, 800, 'Hello']]]), { name: 'a.pdf', ask: text });
  assert.equal(pdf.answer['text'], '[page 1] Hello');
});

test(
  'open.hostile: a parser that hangs, works on, eats memory or fills the disk is ended from outside',
  ON_MAC,
  async (t) => {
    const { sandbox, root } = sandboxLab(t);
    mkdirSync(join(root, 'bad'));
    writeFileSync(join(root, 'secret'), 'x');
    const cases: [name: string, code: string, says: RegExp, limits?: ParserParts['limits']][] = [
      ['hangs', 'setInterval(() => {}, 1000)', /^timeout: .*longer than 1.5 seconds/, { timeoutMs: 1500 }],
      ['works-on', 'for (;;);', /^timeout: .*more than 1 seconds of work/, { cpuMs: 1000 }],
      [
        'eats-memory-outside-of-its-heap',
        'const all = []; setInterval(() => all.push(Buffer.alloc(40e6, 1)), 20)',
        /^too_large: .*512 MB of memory/,
      ],
      [
        'eats-its-heap',
        'const all = []; for (;;) all.push(Array.from({ length: 1e5 }, (_, i) => ({ i })))',
        /^too_large: .*512 MB of memory/,
      ],
      [
        'fills-the-disk',
        `import { appendFileSync } from 'node:fs';
       setInterval(() => appendFileSync(process.env.TMPDIR + 'x' + Math.random(), Buffer.alloc(5e6, 1)), 20)`,
        /^too_large: .*20 MB on the disk/,
        { scratchBytes: 20 * 1024 ** 2 },
      ],
      // Nothing leads out: neither the network nor a file beside its own.
      [
        'looks-around',
        `import { readFileSync } from 'node:fs'; import { connect } from 'node:net';
       const tried = [];
       try { readFileSync(${JSON.stringify(join(root, 'secret'))}); tried.push('file'); } catch {}
       connect(443, '127.0.0.1').on('connect', () => tried.push('net')).on('error', (e) => tried.push(e.code)).on('close', () => {
         process.stdout.write(JSON.stringify({ fault: { code: 'unsupported', message: tried.join() } }));
       });`,
        /^unsupported: EPERM$/,
      ],
    ];
    for (const [name, code, says, limits = {}] of cases) {
      const start = join(root, 'bad', `${name}.mjs`);
      writeFileSync(start, code);
      const x = lab(t, sandbox, { limits, program: { bundle: null, start, files: [start], folders: [] } });
      assert.match(await refusal(x.ask(BOOK)), says, name);
      assert.deepEqual(x.jobs(), [], `${name}: its scratch is gone`);
    }
    // What stands between two looks is seen at the end, by the peak that the system has kept, and nothing of it is used.
    const rare = { lookMs: 60_000, peekMs: 60_000 };
    const start = join(root, 'bad', 'bursts.mjs');
    const said = JSON.stringify({ ok: { kind: 'csv', answer: { rows: 1 } } });
    writeFileSync(start, `Buffer.alloc(899e6, 1); process.stdout.write(${JSON.stringify(said)});`);
    const burst = lab(t, sandbox, {
      ...{ limits: rare, program: { bundle: null, start, files: [start], folders: [] } },
    });
    assert.match(await refusal(burst.ask(BOOK)), /^too_large: .*512 MB of memory/);
    const wide = deflateSync(Buffer.alloc(300 * 1024 ** 2, ' '));
    assert.match(
      await refusal(
        lab(t, sandbox, { limits: rare }).ask(makePdf([[]], { packed: wide }), {
          ...{ name: 'a.pdf', ask: { op: 'read', part: 'text' } },
        }),
      ),
      /^too_large: .*512 MB of memory/,
    );
    // A page of 1 MB in the file and of 1 GB in the program. Its library knows no limit of its own.
    const packed = deflateSync(Buffer.alloc(1024 ** 3, ' '));
    const page = { name: 'a.pdf', ask: { op: 'read', part: 'text' } } as const;
    const x = lab(t, sandbox);
    assert.match(await refusal(x.ask(makePdf([[]], { packed }), page)), /^too_large: .*512 MB of memory/);
    assert.deepEqual(x.jobs(), []);
    assert.equal((await x.ask(BOOK)).kind, 'xlsx');
  },
);
