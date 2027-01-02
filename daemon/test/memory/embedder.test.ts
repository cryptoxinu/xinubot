import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { type Server, createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { EmbedderChild, FLAGS, type PinnedModel, SLEEP_MS } from '../../src/memory/embed/child.ts';
import { LOAD_MARK, VectorKeeper } from '../../src/memory/embed/keeper.ts';
import { CachedVectors } from '../../src/memory/embed/text-vectors.ts';
import { profileFor, tied } from '../../src/local-model/sandbox.ts';
import { ShortVectors } from '../../src/memory/retrieve/vectors.ts';
import type { Clock } from '../../src/ports.ts';
import { FakeClock, settle } from '../support/fake-clock.ts';
import { ledgerLab, recallLab, FakeEmbedder } from '../support/memory-lab.ts';
import { tempRoot } from '../support/temp-store.ts';

const FILE = 'the weights of a model';

/** The child with a program of the test behind its socket, and a clock that a test moves: only its short waits are real. */
function childLab(t: TestContext) {
  // A path of a socket is short, and the folder of a test may not be.
  const dir = mkdtempSync(join(tmpdir(), 'xe-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fake = new FakeClock();
  const clock: Clock = {
    now: () => fake.now(),
    elapsed: () => fake.elapsed(),
    setTimer(ms, fn) {
      if (ms > 1_000) return fake.setTimer(ms, fn);
      const timer = setTimeout(fn, Math.min(ms, 5));
      return { cancel: () => clearTimeout(timer) };
    },
  };
  const file = join(dir, 'model.gguf');
  writeFileSync(file, FILE);
  const pinned: PinnedModel = {
    ...{ model: 7, program: join(dir, 'program'), file },
    sha256: createHash('sha256').update(FILE).digest('hex'),
  };
  const lab = {
    ...{ dir, clock: fake, pinned, socket: join(dir, 'run', 'embed.sock'), kb: 1_000, broken: false },
    ...{
      started: 0,
      slept: 0,
      reports: [] as (string | null)[],
      bodies: [] as string[],
      servers: [] as Server[],
    },
    child: null as unknown as EmbedderChild,
    awake: () => Promise.resolve(),
  };
  mkdirSync(join(dir, 'run'));
  let woken: () => void = () => undefined;
  const start = (_: PinnedModel, socket: string): ChildProcess => {
    lab.started++;
    const child = new EventEmitter() as ChildProcess;
    const gone = (): boolean => {
      server.close();
      server.closeAllConnections();
      return child.emit('exit', 1);
    };
    const server = createServer((q, a) => {
      let body = '';
      q.on('data', (b: Buffer) => (body += b.toString()));
      q.on('end', () => {
        if (q.url === '/health') return a.end('{}');
        lab.bodies.push(body);
        const { input } = JSON.parse(body) as { input: string[] };
        const data = input.map((text, index) => {
          const v = Buffer.alloc(384 * 4);
          v.writeFloatLE(text.length / 1_000, 0);
          return { index, embedding: v.toString('base64') };
        });
        return a.end(JSON.stringify({ data: data.toReversed() }));
      });
    });
    Object.assign(child, { pid: 4_000 + lab.started, exitCode: null, signalCode: null, kill: gone });
    if (lab.broken) setImmediate(gone);
    else server.listen(socket);
    lab.servers.push(server);
    return child;
  };
  lab.child = new EmbedderChild({
    ...{ clock, log: () => ({ error: () => undefined }) as never, pinned, socket: lab.socket, start },
    ...{ woken: () => woken(), slept: () => lab.slept++, report: (why) => void lab.reports.push(why) },
    memory: () => Promise.resolve(lab.kb),
  });
  t.after(() => lab.child.stop());
  lab.awake = () => {
    const up = new Promise<void>((go) => (woken = go));
    lab.child.wake();
    return up;
  };
  return lab;
}
const never = new AbortController().signal;
/** Lets the loop of events run until something holds. */
async function until(what: () => boolean): Promise<void> {
  for (let i = 0; i < 5_000 && !what(); i++) await new Promise((go) => setTimeout(go, 1));
  assert.ok(what());
}

test('embedder.lifecycle: nothing runs before a question may come, nor five minutes after the last', async (t) => {
  const x = childLab(t);
  await assert.rejects(x.child.embed(['a'], never), /not awake/);
  assert.equal(x.started, 0);
  const up = x.awake();
  x.child.wake();
  await up;
  assert.equal(x.started, 1);
  assert.equal(statSync(x.socket).mode & 0o777, 0o600);
  const [a, b] = await x.child.embed(['four', 'eleven char'], never);
  assert.deepEqual(
    [a?.length, a?.[0], b?.[0]],
    [384, 2, 4],
    'each text has its own, whatever the order they come in',
  );

  await x.clock.advance(SLEEP_MS - 1_000);
  await x.child.embed(['again'], never);
  await x.clock.advance(SLEEP_MS - 1_000);
  assert.deepEqual([x.slept, existsSync(x.socket)], [0, true]);
  await x.clock.advance(2_000);
  assert.deepEqual([x.slept, existsSync(x.socket)], [1, false]);
  assert.equal(x.child.pid, undefined);

  await x.awake();
  assert.equal(x.started, 2);
  // Too much memory: it ends, and the next question starts another one.
  x.kb = 401 * 1024;
  await x.clock.advance(31_000);
  await settle();
  assert.deepEqual([x.slept, x.child.pid], [2, undefined]);

  x.kb = 1_000;
  // Others need the memory: it ends at once, and the next question starts another one.
  await x.awake();
  x.child.rest();
  assert.deepEqual([x.slept, x.child.pid], [3, undefined]);
  await x.awake();
  assert.equal(x.started, 4);
  assert.deepEqual(x.reports, [null, null, null, null]);
});

test('embedder.digest: another file is refused, and three starts that fail are the last ones', async (t) => {
  const x = childLab(t);
  writeFileSync(x.pinned.file, `${FILE}!`);
  x.child.wake();
  await until(() => x.reports.length > 0);
  assert.match(x.reports[0] ?? '', /missing or changed/);
  x.child.wake();
  await settle();
  assert.equal(x.started, 0);

  const y = childLab(t);
  y.broken = true;
  for (let i = 1; i <= 3; i++) {
    y.child.wake();
    await until(() => y.started === i && y.child.pid === undefined);
    await new Promise((go) => setTimeout(go, 10));
  }
  y.child.wake();
  assert.match(y.reports[0] ?? '', /does not start/);
  await y.clock.advance(20 * 60_000);
  y.child.wake();
  await settle();
  assert.equal(y.started, 3);
});

test('embedder.sandbox: no network, and nothing to read or write but its own', () => {
  const p = profileFor({ program: '/x/llama-server', file: '/x/m.gguf', socket: '/d/run/embed.sock' });
  assert.match(p, /^\(version 1\)\n\(deny default\)/);
  assert.match(p, /\(deny network\*\)/);
  // Rules that are taken in from elsewhere say what they like.
  assert.doesNotMatch(p, /import/);
  assert.doesNotMatch(p, /allow mach-lookup/);
  assert.deepEqual(p.match(/file-write\*[^\n]*/g), ['file-write* (literal "/d/run/embed.sock"))']);
  assert.match(profileFor({ program: '/a"b', file: '', socket: '' }), /"\/a\\"b"/);
});

test('embedder.always_busy: after ten minutes the catch-up goes on beside the other work', async (t) => {
  const x = ledgerLab(t);
  const embedder = new FakeEmbedder();
  const vectors = new ShortVectors({ store: () => x.store, clock: x.clock });
  x.keep({ subject: 'Orla Quist', value: 'clerk' });
  const keeper = new VectorKeeper({
    ...{ clock: x.clock, log: () => x.log, store: () => x.store, embedder: () => embedder, vectors },
    host: () => ({ sample: () => Promise.resolve({ loadPerCore: 4, freeDiskBytes: 1e12 }) }),
  });
  // It sleeps every four minutes, and a question wakes it again. So the ten minutes end within the third time.
  const seen: number[] = [];
  for (let i = 0; i < 3; i++) {
    const woken = keeper.woken();
    await x.clock.advance(1);
    await woken;
    await x.clock.advance(4 * 60_000 - 1);
    seen.push(embedder.asked.length);
    keeper.slept();
  }
  assert.deepEqual(seen, [0, 0, 1]);
});

test('embedder.threads: two and no more, or on a busy Mac a question waits for its vector in vain (R-300)', () => {
  const at = (flag: string): string | undefined => FLAGS[FLAGS.indexOf(flag) + 1];
  assert.deepEqual([at('-t'), FLAGS.includes('-tb'), FLAGS.includes('--threads-batch')], ['2', false, false]);
});

test('embedder.busy_host and vectors.swap: the catch-up waits for a busy host and for a question, and leaves one model', async (t) => {
  const x = ledgerLab(t);
  const embedder = new FakeEmbedder();
  const vectors = new ShortVectors({ store: () => x.store, clock: x.clock });
  for (let i = 0; i < 150; i++) x.keep({ subject: `Person ${i}`, value: `clerk ${i}` });
  x.store.tx((tx) => {
    const old = tx.prepare('INSERT INTO vectors (item, model, v, created_at) SELECT id, 1, ?, 1 FROM facts');
    old.run([new Uint8Array(384)]);
  });
  embedder.model = 2;
  let load = 1;
  const keeper = new VectorKeeper({
    ...{ clock: x.clock, log: () => x.log, store: () => x.store, embedder: () => embedder, vectors },
    host: () => ({ sample: () => Promise.resolve({ loadPerCore: load, freeDiskBytes: 1e12 }) }),
  });
  const count = (model: number) =>
    Number(
      x.store.readTx((r) => r.prepare('SELECT count(*) AS n FROM vectors WHERE model = ?').get([model]))?.[
        'n'
      ],
    );
  keeper.asked();
  const woken = keeper.woken();
  await x.clock.advance(1);
  await woken;
  await x.clock.advance(20_000);
  assert.deepEqual([load > LOAD_MARK, embedder.asked.length, count(1)], [true, 0, 150]);
  assert.equal((await embedder.embed(['a question'], never)).length, 1);
  embedder.asked = [];
  load = 0.1;
  // A question comes in the middle of a batch: the batch gives way and is made after it.
  const answer = embedder.answer;
  embedder.answer = (_, signal) =>
    new Promise((_go, no) => signal.addEventListener('abort', () => no(signal.reason as Error)));
  await x.clock.advance(15_000);
  assert.equal(embedder.asked.length, 64);
  assert.match(embedder.asked[0] ?? '', /^Person 149 role: clerk 149$/, 'the newest first');
  keeper.asked();
  embedder.answer = answer;
  await x.clock.advance(1_000);
  assert.equal(count(2), 0);
  await x.clock.advance(5_000);
  await keeper.idle();
  assert.deepEqual([count(1), count(2), vectors.size], [0, 150, 150]);
  // A row that comes while it is awake has its vector at once.
  x.keep({ subject: 'Orla Quist', value: 'baker' });
  const [last] = x.facts("subject = 'Orla Quist'");
  keeper.arrived(last?.id ?? '');
  await x.clock.advance(10);
  await keeper.idle();
  assert.equal(count(2), 151);
  keeper.slept();
  assert.equal(vectors.size, 0);
});

test('vectors.missing: a row that a question interrupted is taken up again, and one refused text holds up no other', async (t) => {
  const x = ledgerLab(t);
  const embedder = new FakeEmbedder();
  const vectors = new ShortVectors({ store: () => x.store, clock: x.clock });
  const keeper = new VectorKeeper({
    ...{ clock: x.clock, log: () => x.log, store: () => x.store, embedder: () => embedder, vectors },
    host: () => null,
  });
  const has = (subject: string): number | null =>
    x.store.readTx(
      (r) =>
        r
          .prepare('SELECT length(v.v) AS n FROM facts f JOIN vectors v ON v.item = f.id WHERE f.subject = ?')
          .get([subject])?.['n'] ?? null,
    ) as number | null;
  const add = (subject: string): void => {
    x.keep({ subject, value: `clerk at ${subject}` });
    keeper.arrived(x.facts(`subject = '${subject}'`)[0]?.id ?? '');
  };
  const woken = keeper.woken();
  await x.clock.advance(1);
  await woken;
  await keeper.idle();

  const { answer } = embedder;
  embedder.answer = (_, signal) =>
    new Promise((_go, no) => signal.addEventListener('abort', () => no(signal.reason as Error)));
  add('Mill');
  await x.clock.advance(1);
  keeper.asked();
  embedder.answer = answer;
  await x.clock.advance(100);
  assert.equal(has('Mill'), null);
  await x.clock.advance(5_000);
  await keeper.idle();
  assert.equal(has('Mill'), 384, 'it did not have to wait for the next start of the embedder');

  // A row that comes just after a question may come: beside it, the question would have its vector too late.
  embedder.asked = [];
  keeper.asked();
  add('Rowan');
  await x.clock.advance(1_000);
  assert.deepEqual(embedder.asked, []);
  keeper.asked();
  await x.clock.advance(1_500);
  assert.deepEqual(embedder.asked, [], 'and longer when the owner goes on');
  await x.clock.advance(1_000);
  await keeper.idle();
  assert.equal(has('Rowan'), 384);

  embedder.answer = (texts, signal) =>
    texts.some((s) => s.includes('Bad')) ? Promise.reject(new Error('too long')) : answer(texts, signal);
  for (const name of ['Alder', 'Bad Harbour', 'Cedar']) add(name);
  await x.clock.advance(10);
  await keeper.idle();
  assert.deepEqual(['Alder', 'Bad Harbour', 'Cedar'].map(has), [384, 0, 384]);
  // It is not tried again, and stands in no comparison.
  embedder.asked = [];
  keeper.slept();
  const again = keeper.woken();
  await x.clock.advance(1);
  await again;
  await x.clock.advance(5_000);
  await keeper.idle();
  assert.deepEqual([embedder.asked, vectors.size], [[], 4]);
  // An embedder that takes nothing marks nothing.
  embedder.answer = () => Promise.reject(new Error('gone'));
  add('Dune');
  await x.clock.advance(10);
  await keeper.idle();
  assert.equal(has('Dune'), null);
});

test('vectors.swap: while the vectors are of another model, a question is answered by words', async (t) => {
  const x = recallLab(t);
  x.keep({ subject: 'Orla Quist', value: 'baker' });
  x.chunk({ text: 'The animal doctor sees Biscuit on Friday' });
  await x.embedAll();
  assert.equal((await x.find('when is the vet for the dog')).items.length, 1);
  x.embedder.model = 2;
  const by = await x.find('when is the vet for the dog');
  assert.equal(by.items.length, 0);
  assert.equal((await x.find('what does Orla Quist do')).items.length, 1);
});

test('embedder.orphan: the program ends with the daemon, also when that is killed at once', async (t) => {
  const code = `const { tied } = await import(${JSON.stringify(new URL('../../src/local-model/sandbox.ts', import.meta.url).href)});
    console.log(tied('/bin/sleep', ['60']).pid); setInterval(() => {}, 1000);`;
  const daemon = spawn(process.execPath, ['--input-type=module', '-e', code], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  t.after(() => daemon.kill('SIGKILL'));
  const pid = await new Promise<number>((go) =>
    daemon.stdout.once('data', (b: Buffer) => go(Number(b.toString()))),
  );
  const runs = (): boolean => {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  };
  t.after(() => runs() && process.kill(pid, 'SIGKILL'));
  assert.ok(runs());
  daemon.kill('SIGKILL');
  await until(() => !runs());

  // While the daemon is there, it lives: long enough to do its work.
  const file = tempRoot(t);
  tied('/bin/sh', ['-c', 'sleep 0.2; : > "$0"', file]);
  await until(() => existsSync(file));

  // Killed on purpose it goes at once, under the number that the daemon knows.
  const child = tied('/bin/sleep', ['60']);
  const gone = new Promise((go) => child.once('exit', (_, signal) => go(signal)));
  child.kill('SIGKILL');
  assert.equal(await gone, 'SIGKILL');
});

test('embedder.text_vectors: another part gets vectors of its texts in time or none, and each line is made once', async () => {
  const clock = new FakeClock();
  const embedder = new FakeEmbedder();
  const vectors = new CachedVectors({ clock, embedder: () => embedder });
  const lines = ['books a table', 'draws a chart', 'books a table'];
  const first = await vectors.of(['a table for two', ...lines], 50);
  assert.deepEqual(
    first,
    ['a table for two', ...lines].map((x) => embedder.of(x)),
  );
  assert.deepEqual(embedder.asked, ['a table for two', 'books a table', 'draws a chart']);
  embedder.asked = [];
  await vectors.of(['a chart of sales', ...lines], 50);
  assert.deepEqual(embedder.asked, ['a chart of sales']);

  const { answer } = embedder;
  embedder.answer = () => new Promise(() => undefined);
  const late = vectors.of(['something new', ...lines], 50);
  await clock.advance(50);
  assert.equal(await late, null);
  assert.equal((await vectors.of(lines, 50))?.length, 3, 'what is there needs no program');
  embedder.answer = () => Promise.reject(new Error('it sleeps'));
  assert.equal(await vectors.of(['something new'], 50), null);
  // Another model has other vectors.
  embedder.answer = answer;
  embedder.model = 2;
  embedder.asked = [];
  await vectors.of(lines, 50);
  assert.equal(embedder.asked.length, 2);
});
