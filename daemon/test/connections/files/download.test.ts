import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { sourceRef } from '../../../src/connections/registry.ts';
import { DRIVE, GRAPH, RUN, filesLab } from '../../support/files-lab.ts';
import { until } from '../../support/model-lab.ts';
import { codeIs } from '../../support/temp-store.ts';

const MB = 1024 * 1024;
const whole = { runId: RUN, maxBytes: 50 * MB };

test('files.download: into the workspace of the run, private and from outside, with nothing left on the way', async (t) => {
  const x = await filesLab(t);
  for (const [suite, host] of [
    ['google', DRIVE],
    ['microsoft', GRAPH],
  ] as const) {
    const others = [{ role: 'writer', kind: 'user', email: 'alex@home.example' }] as const;
    x[suite].add({
      id: `${suite}-1`,
      name: '../../.zshrc',
      body: Buffer.from(`echo ${suite}`),
      others: [...others],
    });
    x[suite].add({ id: `${suite}-2`, name: 'Mine.pdf' });
    const a = await x.joined(suite);
    x.since(host);
    const got = await x.cloud.download(a, `${suite}-1`, whole);
    const root = join(x.f.dir.root, 'workspaces', RUN);
    assert.equal(readFileSync(join(root, got.relPath), 'utf8'), `echo ${suite}`);
    assert.match(got.relPath, /^files\/in\/zshrc/);
    assert.equal(got.origin, 'untrusted');
    assert.deepEqual(got.labels, {
      ...{ spaces: ['personal'], private: true, untrusted: true },
      privateSources: [sourceRef(a.id, `${suite}-1`)],
    });
    assert.equal(x.since(host).length, 3, 'the facts, the bytes, and the facts again');
    // Nobody else can write to it, and yet what it says was written by anybody.
    const mine = await x.cloud.download(a, `${suite}-2`, whole);
    assert.ok(mine.labels.private && mine.labels.untrusted);
  }
  assert.deepEqual(x.quarantined(), []);
  assert.equal(x.placed().length, 4);
  // The place that hands out the bytes heard no token.
  const handed = x.web.asked.filter((r) => r.host === 'files.1drv.com');
  assert.deepEqual(
    handed.map((r) => r.headers.authorization),
    [undefined, undefined],
  );
});

test('files.download_size: 51 MB are refused before a byte is read, and one that grows is cut off', async (t) => {
  const x = await filesLab(t);
  x.google.add({ id: 'large', name: 'Large', size: 51 * MB });
  const small = x.google.add({ id: 'small', name: 'Small', body: Buffer.alloc(100) });
  const a = await x.joined('google');
  x.since(DRIVE);
  await assert.rejects(
    x.cloud.download(a, 'large', { runId: RUN, maxBytes: 500 * MB }),
    codeIs('unsupported'),
  );
  assert.equal(x.since(DRIVE).length, 1);
  await assert.rejects(x.cloud.download(a, 'small', { runId: RUN, maxBytes: 99 }), codeIs('unsupported'));
  // It says that it is small, and is not.
  small.size = 100;
  small.body = Buffer.alloc(3 * MB, 'x');
  await assert.rejects(x.cloud.download(a, 'small', { runId: RUN, maxBytes: MB }), codeIs('unsupported'));
  assert.deepEqual([x.quarantined(), x.placed()], [[], []]);
  assert.equal((await x.view(a.root)).words, 'working');
});

test('files.download_moves: a file that changes, vanishes or breaks off while it is read leaves nothing', async (t) => {
  const x = await filesLab(t);
  for (const suite of ['google', 'microsoft'] as const) {
    const service = x[suite];
    const f = service.add({ id: 'f1', name: 'Moving.pdf' });
    const a = await x.joined(suite);
    service.beforeBytes = (one) => service.change(one);
    await assert.rejects(x.cloud.download(a, 'f1', whole), codeIs('conflict'));
    service.beforeBytes = (one) => service.remove(one);
    await assert.rejects(x.cloud.download(a, 'f1', whole), codeIs('not_found'));
    service.files.push(f);
    service.beforeBytes = () => undefined;
    assert.equal((await x.view(a.root)).words, 'working');
  }
  const a = { id: (await x.list()).accounts.find((v) => v.service === 'google')?.parts?.[0]?.id ?? '' };
  x.google.instead = (_, r) =>
    r.path.includes('alt=media') ? { body: Buffer.alloc(4096), stall: 'cut' } : null;
  await assert.rejects(x.cloud.download({ ...a, space: 'personal' }, 'f1', whole), codeIs('timeout'));
  assert.deepEqual([x.quarantined(), x.placed()], [[], []]);
});

test('files.download_native: a sheet of Google’s own is not converted, and nothing is asked for it', async (t) => {
  const x = await filesLab(t);
  x.google.add({ id: 'sheet', name: 'Budget', type: 'application/vnd.google-apps.spreadsheet' });
  const a = await x.joined('google');
  assert.equal((await x.cloud.meta(a, 'sheet')).nativeSheet, true);
  x.since(DRIVE);
  await assert.rejects(x.cloud.download(a, 'sheet', whole), codeIs('unsupported'));
  const paths = x.since(DRIVE);
  assert.equal(paths.length, 1);
  assert.doesNotMatch(paths.join(' '), /export|alt=media/);
});

test('files.download_elsewhere: a service that sends us to another host is not followed', async (t) => {
  const x = await filesLab(t);
  x.microsoft.add({ id: 'f1', name: 'One' });
  const a = await x.joined('microsoft');
  for (const to of [
    'https://a.example.com/x',
    'https://files.1drv.com.example.com/x',
    'http://files.1drv.com/x',
  ]) {
    x.microsoft.handsOutAt = to;
    const before = x.web.asked.length;
    await assert.rejects(x.cloud.download(a, 'f1', whole), codeIs('tool_failed'), to);
    assert.deepEqual([...new Set(x.web.asked.slice(before).map((r) => r.host))], [GRAPH]);
  }
  x.microsoft.handsOutAt = 'https://files.sharepoint.com/personal';
  assert.equal((await x.cloud.download(a, 'f1', whole)).origin, 'untrusted');
});

test('files.download_paused: a pause of the part ends a download, and nothing goes out after it', async (t) => {
  const x = await filesLab(t);
  x.google.add({ id: 'f1', name: 'One' });
  const a = await x.joined('google');
  let isAsked = false;
  let goOn = (): void => undefined;
  x.google.beforeBytes = () => {
    isAsked = true;
    return new Promise<void>((resolve) => (goOn = resolve));
  };
  const under = x.cloud.download(a, 'f1', whole);
  const ended = assert.rejects(under);
  await until('the bytes are asked for', () => isAsked);
  await x.route('POST /accounts/{id}/pause', { params: { id: a.id }, body: { clientOpId: 'pause-1' } });
  await ended;
  goOn();
  x.since(DRIVE);
  await assert.rejects(x.cloud.search(a, { words: ['one'] }, 5), codeIs('paused'));
  await assert.rejects(x.cloud.download(a, 'f1', whole), codeIs('paused'));
  await x.clock.advance(60 * 60_000);
  assert.deepEqual([x.since(DRIVE), x.quarantined(), x.placed()], [[], [], []]);
});

test('files.download_killed: what a kill left in the quarantine goes at the next start, and nothing else does', async (t) => {
  const x = await filesLab(t);
  const at = (name: string): string => join(x.f.dir.root, 'quarantine', name);
  writeFileSync(at('cloud-0000-left'), 'half a file');
  writeFileSync(at('of-somebody-else'), 'a download');
  await x.restart();
  assert.equal(await x.f.host?.need('cloud-files'), 'ready');
  assert.deepEqual(x.quarantined(), ['of-somebody-else']);
});
