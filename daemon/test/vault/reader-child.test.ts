import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { createLogger } from '../../src/log.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import { REST_MS, ReaderChild, type ReaderParts, type VaultReader } from '../../src/vault/reader/child.ts';
import { profileFor } from '../../src/local-model/sandbox.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { macAsks } from '../support/mac-asks.ts';
import { until } from '../support/model-lab.ts';
import { killOnEnd } from '../support/on-end.ts';
import { ON_MAC } from '../support/sandbox-lab.ts';

const PROGRAM = join(import.meta.dirname, '..', 'support', 'reader-program.ts');
const MODEL = 'the weights';
const SECRET = 'marigoldfield';

/** One message, and the first question about it. */
const ask = (reader: VaultReader, text: string, before?: string): Promise<string> =>
  reader.read((q) => q.find({ text, ...(before === undefined ? {} : { before: [{ text: before }] }) }));

/** The reader with a program of the test in the place of the real one. Its clock stands still but for its looks. */
function lab(t: TestContext, o: { how?: string; model?: string } & Partial<ReaderParts> = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'xr-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [socket, notes, file] = [join(dir, 'r.sock'), join(dir, 'notes'), join(dir, 'model')] as const;
  writeFileSync(file, o.model ?? MODEL);
  writeFileSync(notes, '');
  const clock = new FakeClock();
  let starts = 0;
  const lines: string[] = [];
  const log = createLogger({ write: (l) => lines.push(l), clock, redactor: new PatternRedactor() });
  const sha256 = createHash('sha256').update(MODEL).digest('hex');
  const reader = new ReaderChild({
    ...{ clock, log: () => log, socket, pressure: () => Promise.resolve(1) },
    pinned: { program: process.execPath, file, sha256 },
    memory: () => Promise.resolve(1024),
    start: (_, at) => {
      const child = spawn(process.execPath, [PROGRAM, at, notes, o.how ?? ''], {
        ...{ stdio: ['pipe', 'ignore', 'ignore'], env: {} },
      });
      starts += 1;
      killOnEnd(t, child);
      return child;
    },
    ...o,
  });
  t.after(() => reader.stop());
  const said = () =>
    readFileSync(notes, 'utf8')
      .split('\n')
      .filter((l) => l !== '')
      .map(
        (l) =>
          JSON.parse(l) as {
            started?: number;
            asked?: string;
            slot?: number;
            args?: string[];
            env?: string[];
          },
      );
  /** What needs time gets it, in steps that are short beside every limit but the looks for the socket. */
  const soon = async <T>(work: Promise<T>, step = 1): Promise<T> => {
    let isDone = false;
    const end = work.finally(() => (isDone = true));
    end.catch(() => undefined);
    while (!isDone) await clock.advance(step);
    return end;
  };
  return { reader, clock, lines, said, soon, starts: () => starts, socket };
}

test('reader.child: it starts for the first message, answers, and ends ten minutes after the last', async (t) => {
  const x = lab(t);
  assert.equal(x.reader.pid, undefined, 'nothing runs before it is needed');
  const answer = await x.soon(ask(x.reader, SECRET, 'what is it?'));
  assert.ok(answer.startsWith('the answer to '));
  const { pid } = x.reader;
  assert.ok(pid !== undefined);
  await x.soon(ask(x.reader, 'one more'));
  assert.equal(x.reader.pid, pid);

  // The words go over the socket: no argument, no environment and no line of the log holds them.
  const [start, ...asked] = x.said();
  assert.ok(!JSON.stringify(start).includes(SECRET));
  assert.ok(JSON.stringify(asked).includes(SECRET));
  assert.ok(!x.lines.join('').includes(SECRET));

  await x.clock.advance(REST_MS - 60_000);
  assert.equal(x.reader.pid, pid);
  await x.soon(ask(x.reader, 'and another'));
  await x.clock.advance(REST_MS - 1_000);
  assert.equal(x.reader.pid, pid, 'each message begins the ten minutes anew');
  await x.clock.advance(2_000);
  assert.equal(x.reader.pid, undefined);
  assert.equal(existsSync(x.socket), false);
  await x.soon(ask(x.reader, 'after the rest'));
  assert.equal(x.starts(), 2);
});

test('reader.child: another file than the pinned one is asked nothing', async (t) => {
  const x = lab(t, { model: 'other weights' });
  await assert.rejects(x.soon(ask(x.reader, SECRET)));
  assert.equal(x.reader.why, 'changed');
  assert.ok(!JSON.stringify(x.said()).includes(SECRET));
  assert.equal(x.reader.pid, undefined);
  await assert.rejects(ask(x.reader, SECRET));
  assert.equal(x.starts(), 0, 'the program never sees it, and waiting does not make it the right one');
});

test('reader.child: without the program, or with too little memory, nothing is read and it says why', async (t) => {
  const none = lab(t, { pinned: null });
  await assert.rejects(ask(none.reader, SECRET));
  assert.deepEqual([none.reader.why, none.starts()], ['missing', 0]);

  let level = 4;
  const tight = lab(t, { pressure: () => Promise.resolve(level) });
  await assert.rejects(tight.soon(ask(tight.reader, SECRET)));
  assert.deepEqual([tight.reader.why, tight.starts()], ['memory', 0]);
  assert.ok(!JSON.stringify(tight.said()).includes(SECRET));
  level = 1;
  await tight.soon(ask(tight.reader, 'now there is room'));
  assert.equal(tight.reader.why, null);
});

test('reader.child: a program that ends is started three times in ten minutes and no more', async (t) => {
  const x = lab(t, { how: 'ends' });
  for (let n = 0; n < 5; n++) await assert.rejects(x.soon(ask(x.reader, SECRET)));
  assert.deepEqual([x.starts(), x.reader.why], [3, 'fails']);
  await x.clock.advance(11 * 60_000);
  assert.equal(x.reader.why, null, 'it may run later');
  await assert.rejects(x.soon(ask(x.reader, SECRET)));
  assert.equal(x.starts(), 4);
});

test('reader.child: an error of the program names none of the words it was asked about', async (t) => {
  const x = lab(t, { how: 'fails' });
  await assert.rejects(x.soon(ask(x.reader, SECRET)), (e: Error) => !String(e).includes(SECRET));
  assert.ok(JSON.stringify(x.said()).includes(SECRET), 'it was asked');
  assert.ok(!x.lines.join('').includes(SECRET));
});

test('reader.child: how sure it is comes from the first word alone, and each question keeps its place', async (t) => {
  const x = lab(t);
  const sure = await x.soon(
    x.reader.read(async (q) => {
      await q.find({ text: 'the gate' });
      return q.check({ text: 'the gate' }, 'gate');
    }),
  );
  // Three parts of four that are yes or no.
  assert.equal(sure.toFixed(2), '0.75');
  const slots = (words: string) => x.said().flatMap((l) => (l.asked?.startsWith(words) ? [l.slot] : []));
  assert.deepEqual(slots('Message: the gate'), [0, 1]);
  assert.deepEqual(slots('Message: .').sort(), [0, 1], 'both are warm before the first message');
});

test('reader.child: a program that runs and answers nothing is ended, and after three it says why (LC-8)', async (t) => {
  for (const how of ['fails', 'hangs']) {
    const x = lab(t, { how });
    let from = 0;
    for (let n = 1; n <= 3; n++) {
      const work = ask(x.reader, SECRET);
      work.catch(() => undefined);
      // The program begins in real time, in which this clock runs as it likes. Its limit counts from the first question.
      const asked = x.said().filter((l) => l.asked !== undefined).length;
      while (x.said().filter((l) => l.asked !== undefined).length === asked) await x.clock.advance(1);
      from = x.clock.elapsed();
      await assert.rejects(x.soon(work, how === 'hangs' ? 20 : 1));
      assert.equal(x.reader.pid, undefined, `${how}: a program that does not answer is ended`);
    }
    assert.ok(x.clock.elapsed() - from <= 60_000, how);
    assert.equal(x.reader.why, 'fails', how);
    const { length } = x.said();
    await assert.rejects(ask(x.reader, SECRET));
    assert.equal(x.said().length, length, `${how}: nobody waits for it any more`);
    await x.clock.advance(11 * 60_000);
    assert.equal(x.reader.why, null);
  }
});

test('reader.child: a program that takes too much memory is ended, and stop ends it at once', async (t) => {
  let kb = 1024;
  const x = lab(t, { memory: () => Promise.resolve(kb) });
  await x.soon(ask(x.reader, 'hello'));
  await x.clock.advance(31_000);
  assert.ok(x.reader.pid !== undefined);
  kb = 5 * 1024 * 1024;
  await x.clock.advance(31_000);
  await until('it has ended', () => x.reader.pid === undefined);
  await x.soon(ask(x.reader, 'again'));
  x.reader.stop();
  assert.equal(x.reader.pid, undefined);
  await assert.rejects(ask(x.reader, 'too late'));
});

test('reader.child: a look at its memory that fails once is no end of the looks (LC-30)', async (t) => {
  const says: (() => Promise<number>)[] = [
    () => Promise.reject(new Error('ps gave nothing')),
    () => Promise.resolve(1024),
    () => Promise.resolve(5 * 1024 * 1024),
  ];
  const x = lab(t, { memory: () => says.shift()!() });
  await x.soon(ask(x.reader, 'hello'));
  await x.clock.advance(31_000);
  await until('it was looked at', () => says.length === 2);
  assert.equal(x.lines.filter((l) => l.includes('vault.reader')).length, 1);
  await x.clock.advance(31_000);
  assert.ok(x.reader.pid !== undefined);
  await x.clock.advance(31_000);
  await until('it has ended', () => x.reader.pid === undefined);
});

test('reader.child: a Mac that comes to be short of memory gets it back, and the reader is no broken one (LC-30)', async (t) => {
  let level = 1;
  const x = lab(t, { pressure: () => Promise.resolve(level) });
  for (let n = 1; n <= 4; n++) {
    level = 1;
    await x.soon(ask(x.reader, 'hello'));
    await x.clock.advance(31_000);
    assert.ok(x.reader.pid !== undefined);
    level = 2;
    await x.clock.advance(31_000);
    await until('it has ended', () => x.reader.pid === undefined);
    assert.equal(x.reader.why, 'memory');
  }
  assert.equal(x.starts(), 4);
});

test(
  'reader.sandbox: a program in it opens its own socket and reaches no network and no file of the owner',
  ON_MAC,
  async (t) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'xr-')));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const [socket, letter, model] = [join(dir, 'r.sock'), join(dir, 'letter'), join(dir, 'model')] as const;
    writeFileSync(letter, 'a letter of the owner');
    writeFileSync(model, MODEL);
    const server = createServer((s) => s.end('reached')).listen(0, '127.0.0.1');
    t.after(() => server.close());
    await new Promise((go) => server.once('listening', go));
    const { port } = server.address() as { port: number };
    const inside = async (
      program: string,
      ...args: string[]
    ): Promise<{ code: number | null; out: string }> => {
      const profile = profileFor({ program: realpathSync(program), file: model, socket });
      const child = spawn('/usr/bin/sandbox-exec', ['-p', profile, program, ...args], {
        stdio: ['ignore', 'pipe', 'ignore'],
        env: {},
        cwd: '/',
      });
      killOnEnd(t, child);
      let out = '';
      child.stdout.setEncoding('utf8').on('data', (part: string) => (out += part));
      const code = await new Promise<number | null>((go) => child.once('close', go));
      return { code, out };
    };
    // What it may read shows that the program runs at all.
    assert.deepEqual(await inside('/bin/cat', model), { code: 0, out: MODEL });
    assert.equal((await inside('/bin/cat', letter)).out, '');
    assert.notEqual((await inside('/usr/bin/nc', '-w', '2', '127.0.0.1', String(port))).code, 0);
    assert.notEqual((await inside('/usr/bin/nc', '-w', '2', '-l', '127.0.0.1', '0')).code, 0);
    assert.notEqual((await inside('/usr/bin/touch', join(dir, 'made'))).code, 0);
    assert.equal(existsSync(join(dir, 'made')), false);
  },
);

test(
  'reader.services: a program in it is answered by no service of the Mac and not by its log, with the graphics part too',
  ON_MAC,
  (t) => {
    const { root, python, library, main, outside, inside } = macAsks(t);
    const without = outside();
    t.diagnostic(`outside: ${without.length}`);
    for (const what of ['com.apple.logd', 'com.apple.trustd.agent', 'com.apple.cfprefsd.daemon', 'a packet'])
      assert.ok(
        without.includes(what),
        `the probe itself is wrong, as this answers without a sandbox: ${what}`,
      );
    const METAL = 'the program of a part of macOS';
    for (const what of ['the log of the system', 'memory of the system', METAL])
      assert.ok(without.includes(what), what);
    for (const graphics of [false, true]) {
      // Python reads its own library, which the program of a model does not have.
      const rules = `${profileFor({ program: python, file: main, socket: join(root, 'r.sock'), graphics })}
        (allow file-read* (subpath "${library}")) (allow file-read-metadata (path-ancestors "${library}"))`;
      const given = inside(rules);
      // The one that makes the programs for the graphics part is asked on purpose.
      assert.deepEqual(given, graphics ? [METAL, 'end'] : ['end'], `graphics: ${graphics}`);
    }
  },
);
