import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { type TestContext, test } from 'node:test';
import { systemClock } from '../../src/clock.ts';
import type { Clock } from '../../src/ports.ts';
import { Extractor } from '../../src/web/fetch/extractor.ts';
import { readerRules } from '../../src/web/fetch/page-process.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { page } from '../support/fixture-web.ts';
import { pdfOf } from '../support/hostile-pages.ts';
import { onEnd } from '../support/on-end.ts';
import { LONG, open, task } from '../support/pages.ts';
import { webLab } from '../support/web-lab.ts';

/** A page of a megabyte, which ended the whole daemon when a thread of it read pages. */
const MANY = `<!doctype html><title>x</title>${'<b>x</b><i>y</i>'.repeat(60_000)}`;
/** Within the limits, and takes a while. */
const SLOW = `<!doctype html><title>x</title>${'<p>word <a href="/x">word</a></p>'.repeat(20_000)}`;

function lab(t: TestContext, clock: Clock = systemClock) {
  const e = new Extractor({ clock, records: null });
  onEnd(t, () => e.stop());
  const html = (text: string, by = 'one') =>
    e.read(by, { kind: 'html', url: 'https://example.com/' }, Buffer.from(text));
  return { e, html };
}
/** The programs that read pages for this process. */
const readers = (): number[] => {
  const { stdout } = spawnSync('pgrep', ['-P', String(process.pid), '-f', 'page-reader'], {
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

  // A page that takes too long takes its program with it, and the next one gets a new one.
  assert.equal((await html(page('Two', LONG))).title, 'Two');
  const failed = assert.rejects(html(SLOW), {
    code: 'unsupported',
    message: 'this page takes too long to read',
  });
  await new Promise((r) => setImmediate(r));
  await clock.advance(10_001);
  await failed;
  assert.equal((await html(page('Three', LONG))).title, 'Three');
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

test('extractor.turns: two at a time, and the pages of one run do not hold up another', async (t) => {
  const { e, html } = lab(t);
  const order: string[] = [];
  const read = (by: string) => html(page(by, LONG), by).then(() => void order.push(by));
  await Promise.all([...Array.from({ length: 8 }, () => read('many')), read('other')]);
  assert.ok(e.running <= 2);
  assert.ok(order.indexOf('other') <= 3, order.join(' '));
});

test(
  'extractor.sandbox: whoever takes over the program reads, writes, starts and reaches nothing',
  { skip: process.platform !== 'darwin' && 'the sandbox is a part of macOS' },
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
