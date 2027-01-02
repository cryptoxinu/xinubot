import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { systemClock } from '../../src/clock.ts';
import type { Clock } from '../../src/ports.ts';
import { Extractor } from '../../src/web/fetch/extractor.ts';
import { type ReaderParts, readerRules } from '../../src/web/fetch/page-process.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { page } from '../support/fixture-web.ts';
import { pdfOf } from '../support/hostile-pages.ts';
import { linkedCheckout } from '../support/linked-checkout.ts';
import { onEnd } from '../support/on-end.ts';
import { LONG, open, task } from '../support/pages.ts';
import { codeIs } from '../support/temp-store.ts';
import { webLab } from '../support/web-lab.ts';
import { onMac } from '../../../tools/src/skips.ts';

/** A page of a megabyte, which ended the whole daemon when a thread of it read pages. */
const MANY = `<!doctype html><title>x</title>${'<b>x</b><i>y</i>'.repeat(60_000)}`;
/** Within the limits, and takes a while. */
const SLOW = `<!doctype html><title>x</title>${'<p>word <a href="/x">word</a></p>'.repeat(20_000)}`;

const ODD = join(import.meta.dirname, '../support/odd-reader.ts');

function lab(t: TestContext, clock: Clock = systemClock, more: Partial<ReaderParts> = {}) {
  const e = new Extractor({ clock, records: null, ...more });
  onEnd(t, () => e.stop());
  const html = (text: string, by = 'one') =>
    e.read(by, { kind: 'html', url: 'https://example.com/' }, Buffer.from(text));
  return { e, html };
}
/** The programs that read pages for this process. */
const readers = (): number[] => {
  const { stdout } = spawnSync('pgrep', ['-P', String(process.pid), '-f', 'page-reader|odd-reader'], {
    encoding: 'utf8',
  });
  return stdout.split('\n').filter(Boolean).map(Number);
};

test('extractor.life: there while there is work, for half a minute longer, and again after a page that broke it', async (t) => {
  const clock = new FakeClock(0);
  const { e, html } = lab(t, clock);
  assert.equal(e.running, 0);
  const pdf = Buffer.from(pdfOf(['Hello there']));
  const [one, two] = await Promise.all([
    html(page('One', LONG)),
    e.read('one', { kind: 'pdf', url: 'https://example.com/a.pdf' }, pdf),
  ]);
  assert.equal(one.title, 'One');
  assert.match(two.text, /Hello there/);
  await clock.advance(29_000);
  assert.equal(e.running, 2);
  await clock.advance(2_000);
  while (e.running > 0) await new Promise((r) => setImmediate(r));
  assert.deepEqual(readers(), []);

  assert.equal((await html(page('Two', LONG))).title, 'Two');
});

test('extractor.late: a page that takes too long takes its program with it, and the next one gets a new one', async (t) => {
  const clock = new FakeClock(0);
  const { e } = lab(t, clock, { reader: ODD });
  const read = (does: string) =>
    e.read('one', { kind: 'html', url: `https://example.com/${does}` }, Buffer.from('x'));
  await read('good');
  let isOver = false;
  const failed = assert
    .rejects(read('never'), { code: 'unsupported', message: 'this page takes too long to read' })
    .finally(() => (isOver = true));
  // In small steps, for the keeper is asked by this clock and answers in real time.
  for (let i = 0; i < 200 && !isOver; i++) {
    await clock.advance(400);
    await new Promise((r) => setTimeout(r, 50));
  }
  await failed;
  assert.equal((await read('next')).title, 'next');
});

test('extractor.heavy: a page that is too much ends alone, also two at once, and the daemon goes on', async (t) => {
  const x = await webLab(t);
  const w = await task(x);
  for (const path of ['/a', '/b']) x.web.set(path, { body: MANY });
  x.web.set('/good', { body: page('Good', LONG) });
  const at = (path: string): string => `https://example.com${path}`;
  const r = await open(x, w, [at('/a'), at('/b'), at('/good')]);
  for (const p of r.pages.slice(0, 2))
    assert.deepEqual(p['error'], {
      code: 'unsupported',
      message: 'this page is too large to read',
      retryable: false,
    });
  assert.equal(r.pages[2]?.['status'], 'ok');
});

test('extractor.death: a program that dies while it reads is a plain answer, and one that dies at rest is none', async (t) => {
  const { e, html } = lab(t);
  const failed = assert.rejects(html(SLOW), { message: 'this page is too large to read' });
  while (e.running === 0) await new Promise((r) => setImmediate(r));
  const [pid = 0] = readers();
  process.kill(pid, 'SIGKILL');
  await failed;
  await html(page('Two', LONG));
  const [next = 0] = readers();
  assert.notEqual(next, pid);
  process.kill(next, 'SIGKILL');
  assert.equal((await html(page('Three', LONG))).title, 'Three');
});

test('extractor.stray: what was not asked for answers no page, and an answer without end ends the program', async (t) => {
  const { e } = lab(t, systemClock, { reader: ODD });
  const title = async (does: string): Promise<string> =>
    (await e.read('one', { kind: 'html', url: `https://example.com/${does}` }, Buffer.from('x'))).title;
  for (const does of ['twice', 'rest', 'late']) {
    assert.equal(await title(does), does);
    const [first] = readers();
    assert.equal(await title('next'), 'next', `after ${does}`);
    assert.equal(await title('good'), 'good', `after ${does}`);
    if (first !== undefined) assert.ok(!readers().includes(first), `after ${does}`);
  }
  await assert.rejects(title('flood'), { message: 'this page is too large to read' });
  assert.equal(await title('next'), 'next');
});

test(
  'extractor.keeper: a page is read again when its keeper was lost, and is not called too large',
  { skip: process.platform !== 'darwin' && onMac('only there a reader has a keeper') },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'xinu-keeper-'));
    onEnd(t, () => rmSync(dir, { recursive: true, force: true }));
    const [program, starts] = [join(dir, 'keeper.mjs'), join(dir, 'starts')];
    // The first so many go when they are asked to look.
    writeFileSync(
      program,
      `import { appendFileSync, readFileSync } from 'node:fs';
      const [starts, lost] = process.argv.slice(4);
      appendFileSync(starts, 'x');
      const isLost = readFileSync(starts, 'utf8').length <= Number(lost);
      const say = () => console.log('{"all":1,"members":[]}');
      say();
      process.stdin.on('data', () => (isLost ? process.exit() : say()));
      process.stdin.on('end', () => process.exit());`,
    );
    const started = (): number => readFileSync(starts, 'utf8').length;
    writeFileSync(starts, '');
    const lostOnce = lab(t, systemClock, { keeper: [program, starts, '1'] });
    assert.equal((await lostOnce.html(SLOW)).title, 'x');
    assert.equal(started(), 2);
    writeFileSync(starts, '');
    const always = lab(t, systemClock, { keeper: [program, starts, '9'] });
    await assert.rejects(always.html(SLOW), {
      code: 'tool_failed',
      message: 'the part that reads pages does not start on this Mac',
    });
    assert.equal(started(), 2);
  },
);

test('extractor.turns: two at a time, and the pages of one run do not hold up another', async (t) => {
  const { e } = lab(t);
  // The order in which the programs are given the pages. When one is done hangs on how fast its program is.
  const given: string[] = [];
  const running: number[] = [];
  const read = (by: string) => {
    const job = {
      kind: 'html' as const,
      get url(): string {
        given.push(by);
        running.push(e.running);
        return 'https://example.com/';
      },
    };
    return e.read(by, job, Buffer.from(page(by, LONG)));
  };
  await Promise.all([...Array.from({ length: 8 }, () => read('many')), read('other')]);
  assert.ok(Math.max(...running) <= 2, running.join(' '));
  assert.equal(given.length, 9);
  // The two that came before it have their turn first, and one of them may still wait for its program to start.
  assert.ok(given.indexOf('other') <= 2, given.join(' '));
});

test('extractor.sandbox: in a copy of a checkout it may read the packages where they really lie', (t) => {
  const { root, packages } = linkedCheckout(t);
  const rules = readerRules('xinu.job.test', root);
  const [own, real] = [root, packages].map((path) => JSON.stringify(path));
  assert.ok(rules.includes(`(allow file-read* (subpath ${own}) (subpath ${real}))`), rules);
  const ways = `(allow file-read-metadata (path-ancestors ${own}) (path-ancestors ${real}))`;
  assert.ok(rules.includes(ways), rules);
  // A link to any other folder opens nothing.
  const { root: odd } = linkedCheckout(t, 'letters');
  assert.throws(() => readerRules('xinu.job.test', odd), codeIs('sandbox_unavailable'));
});

test(
  'extractor.sandbox: whoever takes over the program reads, writes, starts and reaches nothing',
  { skip: process.platform !== 'darwin' && onMac('the sandbox is a part of macOS') },
  async (t) => {
    const server = createServer((s) => s.destroy()).listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    const { port } = server.address() as { port: number };
    const tries = `
      import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
      import { spawnSync } from 'node:child_process';
      import { connect } from 'node:net';
      const did = [];
      const tried = (name, fn) => { try { fn(); did.push(name); } catch {} };
      tried('home', () => readdirSync(${JSON.stringify(process.env['HOME'] ?? '/Users')}));
      tried('hosts', () => readFileSync('/etc/hosts'));
      tried('write', () => writeFileSync('/private/tmp/xinu-reader-${process.pid}', 'x'));
      tried('start', () => { const { error } = spawnSync('/bin/echo'); if (error) throw error; });
      const s = connect(${port}, '127.0.0.1');
      s.on('connect', () => { did.push('network'); s.destroy(); });
      s.on('error', () => undefined);
      s.on('close', () => console.log(JSON.stringify(did)));`;
    const args = ['-p', readerRules('xinu.job.test'), process.execPath, '--input-type=module', '-e', tries];
    const said = execFileSync('/usr/bin/sandbox-exec', args, { encoding: 'utf8', env: {}, cwd: '/' });
    assert.deepEqual(JSON.parse(said), []);
  },
);
