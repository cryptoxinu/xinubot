import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { startFixtureWeb } from '../support/fixture-web.ts';
import { sameInternet } from '../support/mail-daemon.ts';
import { until } from '../support/model-lab.ts';
import { zipOf } from '../support/old-assistant.ts';
import { onOneDisk } from '../support/open-folder.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';
import { HELLO, answer, blob, commit, greeting, nameOf, packOf, packed, serveMade, tree } from './git-web.ts';
import {
  TWO,
  accept,
  copies,
  ended,
  lab,
  newFolder,
  notices,
  readImport,
  said,
  shown,
  skill,
  touch,
  upload,
  waiting,
} from './support.ts';

/** What was laid out to be copied. */
const scratchOf = (d: { root: string }): string[] => {
  const scratch = join(d.root, 'workspaces', '.plug-ins');
  return existsSync(scratch) ? readdirSync(scratch) : [];
};
const ARCHIVE = zipOf(Object.entries(TWO).map(([name, data]) => ({ name, data })));

test('import.crash: a kill in the middle leaves one import, one copy and one question', async (t) => {
  for (const point of ['plug_in_unpacked', 'plug_in_copied', 'plug_in_told'])
    await t.test(point, async (t) => {
      const { d } = await lab(t);
      const source = { kind: 'archive', blob: await upload(d, ARCHIVE) };
      d.phone.drop();
      const first = await d.asProcess({ XINU_FAULT: `${point}:1` });
      const clientOpId = randomUUID();
      const post = async (): Promise<string> =>
        said(
          await d.phone.call('POST', '/imports', { clientOpId, kind: 'extension', input: { source } }),
          'importId',
        );
      await post().catch(() => undefined);
      assert.deepEqual(await first.ended, { code: null, signal: 'SIGKILL' });

      d.phone.drop();
      const second = await d.asProcess();
      // The phone may have had no answer, so it sends the same again.
      const { state, report } = await ended(d, await post());
      assert.equal(state, 'ready', JSON.stringify(report));
      assert.deepEqual(
        (await waiting(d)).map((p) => p.id),
        [report.proposalId],
      );
      assert.deepEqual(
        (await shown(d)).map((p) => [p.state, p.digest]),
        [['offered', report.digest]],
      );
      assert.deepEqual(copies(d), [`garden-helper/${report.digest}`]);
      assert.deepEqual(scratchOf(d), []);
      await second.helper.call('daemon.shutdown', {});
      await second.ended;
      assert.equal(d.rows("SELECT id FROM imports WHERE kind = 'extension'").length, 1);
    });
});

test('git.crash: a kill during a fetch leaves no file, and the next start goes on with it or says why not', async (t) => {
  const AT = 'example.com/someone/garden';
  const file = blob(skill('small'));
  const root = tree(['100644', 'SKILL.md', nameOf(file)]);
  const top = commit(root);
  const pack = (): Buffer => packOf([top, root, file]);
  const [REFS, FILES] = [`${AT}/info/refs`, `${AT}/git-upload-pack`];
  const cases = [
    { at: 'before the server says a word', asks: REFS, then: 'ready' },
    { at: 'in the middle of the files', asks: FILES, then: 'ready' },
    { at: 'in the middle, and the repository is gone since', asks: FILES, then: 'failed' },
    { at: 'when they are laid out and copied', asks: null, then: 'ready' },
  ];
  for (const { at, asks, then } of cases)
    await t.test(at, async (t) => {
      const web = await startFixtureWeb(t);
      serveMade(web, AT, { pack });
      if (asks === REFS) web.set(REFS, { ...greeting(HELLO), stall: 'start' });
      if (asks === FILES) web.set(FILES, { ...answer(packed(pack())), stall: 'middle' });
      const { d } = await lab(t, [], { web });
      const env = sameInternet(web, newFolder(t));
      const source = { kind: 'git', url: `https://${AT}`, commit: nameOf(top) };
      d.phone.drop();
      const first = await d.asProcess(asks === null ? { ...env, XINU_FAULT: 'plug_in_copied:1' } : env);
      await d.phone
        .change('POST', '/imports', { kind: 'extension', input: { source } })
        .catch(() => undefined);
      if (asks !== null) {
        await until('it is asked', () => web.hits(asks) > 0);
        first.child.kill('SIGKILL');
      }
      assert.deepEqual(await first.ended, { code: null, signal: 'SIGKILL' });
      // Before the last byte has come and was judged, nothing of it is on the disk.
      const laidOut = asks === null ? 1 : 0;
      assert.deepEqual([scratchOf(d).length, copies(d).length], [laidOut, laidOut]);
      const imports = d.rows("SELECT id FROM imports WHERE kind = 'extension'").map((r) => String(r['id']));
      assert.equal(imports.length, 1);

      if (then === 'ready') serveMade(web, AT, { pack });
      else web.set(REFS, { status: 404 });
      web.asked.length = 0;
      d.phone.drop();
      const second = await d.asProcess(env);
      // Reading the list starts the module without posting the import again.
      await shown(d);
      await until('it was asked for once more', () => web.hits(REFS) > 0);
      const { state, report } = await ended(d, imports[0] ?? '');
      assert.equal(state, then, JSON.stringify(report));
      const isThere = then === 'ready';
      if (!isThere) assert.match(report.message ?? '', /everybody can read/);
      assert.deepEqual(
        (await waiting(d)).map((p) => p.id),
        isThere ? [report.proposalId] : [],
      );
      assert.deepEqual(
        (await shown(d)).map((p) => [p.id, p.state, p.git?.commit]),
        isThere ? [['small', 'offered', nameOf(top)]] : [],
      );
      assert.deepEqual(copies(d), isThere ? [`small/${report.digest}`] : []);
      // One that is not there any more ends without waiting for the start to clean up.
      await until('what was laid out is gone', () => scratchOf(d).length === 0);
      await second.helper.call('daemon.shutdown', {});
      await second.ended;
      assert.equal(d.rows("SELECT id FROM imports WHERE kind = 'extension'").length, 1);
    });
});

test('import.crash: what has ended Xinu Bot twice does not begin a third time by itself', async (t) => {
  const { d } = await lab(t);
  const source = { kind: 'archive', blob: await upload(d, ARCHIVE) };
  const clientOpId = randomUUID();
  const post = async (): Promise<string> =>
    said(
      await d.phone.call('POST', '/imports', { clientOpId, kind: 'extension', input: { source } }),
      'importId',
    );
  for (let n = 0; n < 2; n++) {
    d.phone.drop();
    const one = await d.asProcess({ XINU_FAULT: 'plug_in_unpacked:1' });
    // The second time the import goes on by itself, and may have ended the program before it is asked.
    await post().catch(() => undefined);
    assert.deepEqual(await one.ended, { code: null, signal: 'SIGKILL' });
  }
  d.phone.drop();
  // The same would happen again, and does not, as nothing of it is unpacked.
  const third = await d.asProcess({ XINU_FAULT: 'plug_in_unpacked:1' });
  const { state, report } = await ended(d, await post());
  assert.equal(state, 'failed');
  assert.match(report.message ?? '', /has ended twice while it read this/);
  assert.deepEqual([copies(d), await waiting(d)], [[], []]);
  await third.helper.call('daemon.shutdown', {});
  await third.ended;
  // The owner can still ask for it.
  d.phone.drop();
  const last = await d.asProcess();
  const again = await readImport(d, { kind: 'archive', blob: await upload(d, ARCHIVE) });
  assert.equal(again.state, 'ready', JSON.stringify(again.report));
  await last.helper.call('daemon.shutdown', {});
  await last.ended;
});

test('git.crash: a fetch by itself that has ended Xinu Bot twice does not begin a third time', async (t) => {
  const web = await startFixtureWeb(t);
  const at = 'example.com/someone/garden';
  const file = blob(skill('small'));
  const root = tree(['100644', 'SKILL.md', nameOf(file)]);
  const top = commit(root);
  const pack = (): Buffer => packOf([top, root, file]);
  serveMade(web, at, { pack });
  const x = await lab(t, [], { web });
  const source = { kind: 'git', url: `https://${at}`, commit: nameOf(top) };
  const { id, report } = await readImport(x.d, source);
  await accept(x.d, report.proposalId);
  await x.d.stop();
  touch(x.d, report, 'SKILL.md');
  const again = async (): Promise<WholeDaemon> => {
    const d = await wholeDaemon(t, [], { root: x.d.root, swap: onOneDisk, web });
    assert.equal(await d.host.need('extensions'), 'ready', d.lines.slice(-8).join(''));
    return d;
  };
  const [refs, files] = [`${at}/info/refs`, `${at}/git-upload-pack`];
  const env = sameInternet(web, newFolder(t));
  const counted = (d = x.d): unknown =>
    d.rows("SELECT report ->> '$.fetches.begun' AS n FROM imports WHERE id = ?", id)[0]?.['n'];

  // A stop in good order counts for nothing, however often.
  web.set(refs, { stall: 'start' });
  for (let n = 0; n < 3; n++) {
    const hits = web.hits(refs);
    const d = await again();
    await until('it is asked', () => web.hits(refs) > hits);
    await d.stop();
    assert.equal(counted(), null);
  }
  serveMade(web, at, { pack });
  web.set(files, { ...answer(packed(pack())), stall: 'middle' });
  for (let n = 1; n <= 2; n++) {
    const hits = web.hits(files);
    x.d.phone.drop();
    const one = await x.d.asProcess(env);
    // The gateway is up before the plug-ins get their turn. Reading the list waits for that turn.
    assert.equal((await shown(x.d))[0]?.state, 'files_changed');
    await until('its files are on their way', () => web.hits(files) > hits);
    one.child.kill('SIGKILL');
    assert.deepEqual(await one.ended, { code: null, signal: 'SIGKILL' });
    assert.equal(counted(), n);
  }

  serveMade(web, at, { pack });
  web.asked.length = 0;
  const d = await again();
  await until(
    'the fetch is decided',
    () => web.asked.length > 0 || d.lines.some((l) => l.includes('ended_twice')),
  );
  assert.deepEqual([web.asked.length, await waiting(d)], [0, []]);
  assert.equal(counted(d), 2, 'a fetch that never began is no third crash');
  assert.ok(!('fetches' in (await ended(d, id)).report));
  assert.deepEqual(
    (await shown(d)).map((p) => [p.id, p.state, p.off?.found]),
    [['small', 'files_changed', 'import_again']],
  );
  // The owner can still have it by asking for it.
  const own = await readImport(d, source);
  assert.equal(own.state, 'ready', JSON.stringify(own.report));
  await accept(d, own.report.proposalId);
  assert.deepEqual(
    (await shown(d)).map((p) => [p.id, p.state]),
    [['small', 'installed']],
  );
});

test('import.crash: a stop in good order counts as no crash, however often', async (t) => {
  const web = await startFixtureWeb(t);
  const at = 'github.com/someone/garden';
  const refs = `${at}/info/refs`;
  const file = blob(skill('small'));
  const root = tree(['100644', 'SKILL.md', nameOf(file)]);
  const top = commit(root);
  web.set(refs, { stall: 'start' });
  let { d } = await lab(t, [], { web });
  const source = { kind: 'git', url: `https://${at}`, commit: nameOf(top) };
  const id = said(
    await d.phone.change('POST', '/imports', { kind: 'extension', input: { source } }),
    'importId',
  );
  for (let n = 1; n <= 4; n++) {
    await until('it is asked', () => web.hits(refs) >= n);
    await d.stop();
    if (n === 4) serveMade(web, at, { pack: () => packOf([top, root, file]) });
    d = await wholeDaemon(t, [], { root: d.root, swap: onOneDisk, web });
    assert.equal(await d.host.need('extensions'), 'ready', d.lines.slice(-8).join(''));
  }
  const { state, report } = await ended(d, id);
  assert.equal(state, 'ready', JSON.stringify(report));
});

test('import.crash: a kill right after the signature is one installation', async (t) => {
  const { d } = await lab(t);
  const { report } = await readImport(d, { kind: 'archive', blob: await upload(d, ARCHIVE) });
  const [asked] = await waiting(d);
  assert.ok(asked !== undefined && asked.id === report.proposalId);
  const body: JsonObject = {
    ...{ clientOpId: randomUUID(), decision: 'accept' },
    authority: d.phone.own({
      ...{ kind: 'proposal', proposalId: asked.id, confirmReplace: false },
      diffDigest: sha256Hex(asked.diff),
    }) as unknown as JsonObject,
  };
  const sign = (): Promise<JsonObject> => d.phone.call('POST', `/proposals/${asked.id}/resolve`, body);
  d.phone.drop();
  const first = await d.asProcess({ XINU_FAULT: 'after_accept_commit:1' });
  await sign().catch(() => undefined);
  assert.deepEqual(await first.ended, { code: null, signal: 'SIGKILL' });
  d.phone.drop();
  const second = await d.asProcess();
  await sign();
  assert.deepEqual(
    (await shown(d)).map((p) => [p.state, p.digest]),
    [['installed', report.digest]],
  );
  assert.deepEqual(await waiting(d), []);
  await second.helper.call('daemon.shutdown', {});
  await second.ended;
  assert.deepEqual([notices(d), copies(d)], [[], [`garden-helper/${report.digest}`]]);
  assert.equal(d.rows("SELECT 1 FROM audit_log WHERE kind = 'extension'").length, 1);
});
