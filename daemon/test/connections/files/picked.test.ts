import assert from 'node:assert/strict';
import { test } from 'node:test';
import { faultsOf } from '../../../src/connections/registry.ts';
import { cardOf, inWords, lookedOf } from '../../../src/find/card.ts';
import { cloudSources } from '../../../src/find/cloud-source.ts';
import { searchAll } from '../../../src/find/sources.ts';
import type { Store } from '../../../src/store/index.ts';
import { GOOGLE_CLIENT } from '../../support/connections-start.ts';
import { sam } from '../../support/fake-auth/profiles.ts';
import { PAPERS, filesLab } from '../../support/files-lab.ts';
import { asked, asker } from '../../support/find-lab.ts';
import { codeIs } from '../../support/temp-store.ts';

const PICKED = 'google_picked';
const SCOPE = 'https://www.googleapis.com/auth/drive.file';

test('files.picked.off: nobody is offered single files before a real account has tried it', async (t) => {
  const x = await filesLab(t);
  assert.deepEqual(
    (await x.list()).services.filter((s) => s.id === PICKED),
    [],
  );
  await assert.rejects(x.add(PICKED));
});

test('files.picked: it asks for no more than the picked files, finds those alone, and says so', async (t) => {
  const x = await filesLab(t, { picks: true });
  for (const p of PAPERS) x.google.add(p);
  assert.deepEqual(
    faultsOf().faults.filter((f) => f.includes(PICKED)),
    [],
  );
  const offered = (await x.list()).services.find((s) => s.id === PICKED);
  assert.match(offered?.note ?? '', /only the files that you pick.*cannot find or name any other file/);

  const { id } = await x.add(PICKED);
  await x.setUp(id, { client_id: GOOGLE_CLIENT, client_secret: 'the-secret-of-the-program' });
  /** The owner signs in, and picks these in the same window. */
  const picks = async (...ids: string[]): Promise<void> => {
    const { url } = await x.open(id);
    x.google.pick(url, ids);
    const said = await x.finish(id, x.auth.google.consent(url, { as: sam }));
    assert.equal(said.status, 'connected');
  };
  await picks('lease');
  assert.deepEqual(x.auth.google.grants[0]?.scopes, [SCOPE]);
  const row = await x.view(id);
  assert.deepEqual([row.words, row.label], ['working', sam.email]);
  assert.deepEqual(row.can, { reads: ['the files in your Google Drive that you pick for it'], asks: [] });

  const a = { id, space: 'personal' };
  const found = async (): Promise<string[]> =>
    (await x.cloud.search(a, { words: ['rent'] }, 20)).hits.map((h) => h.fileId).sort();
  assert.deepEqual(await found(), ['lease'], 'two more hold this word');
  await assert.rejects(x.cloud.meta(a, 'rent'), codeIs('not_found'));
  await assert.rejects(x.cloud.keep(a, 'rent', { maxBytes: 1e6 }), codeIs('not_found'));
  assert.equal((await x.cloud.keep(a, 'lease', { maxBytes: 1e6 })).name, 'Lease 2026.pdf');

  // The card says that there may be others, also when it has found one.
  const parts = {
    ...{ store: () => x.f.store as Store, cloud: () => x.cloud },
    ...{ isOn: () => Promise.resolve(true), room: () => undefined },
  };
  const { hits, looked } = await searchAll(
    { clock: x.clock, failed: () => undefined },
    cloudSources(parts, asker),
    asked(['rent']),
    new AbortController().signal,
  );
  assert.equal(hits.length, 1);
  assert.deepEqual(looked[0]?.limits, ['picked_only']);
  const search = {
    ...{ id: 'fpk_1', request: 'rent', goal: { kind: 'chat' as const }, candidates: { shown: [], keys: [] } },
  };
  assert.match(
    inWords(cardOf(search, { looked: lookedOf(looked) }), 'UTC'),
    /The files you picked in Google Drive, .* \(looked; no other file there can be found\)/,
  );

  // Signing in once more adds files, and it is the same account as before.
  const { binding } = x.row(id);
  await picks('rent');
  assert.deepEqual(await found(), ['lease', 'rent']);
  assert.equal(x.row(id)['binding'], binding);

  // Google would let this program write to what was picked. Nobody is asked for that here.
  const { url } = await x.open(id, { use: 'read_write' });
  await assert.rejects(x.finish(id, x.auth.google.consent(url, { as: sam })));
  assert.equal(x.cloud.mayWrite(a), false);
  assert.deepEqual(await found(), ['lease', 'rent'], 'and what worked goes on');
});

test('files.picked.beside: it goes beside the whole of Google, and its end leaves that alone', async (t) => {
  const x = await filesLab(t, { picks: true });
  for (const p of PAPERS) x.google.add(p);
  const whole = await x.joined('google');
  // The program of the owner is known already, so there is no guide.
  const { id, next } = await x.add(PICKED);
  assert.equal(next, 'sign_in');
  const { url } = await x.open(id);
  x.google.pick(url, ['lease']);
  await x.finish(id, x.auth.google.consent(url, { as: sam }));
  await x.route('DELETE /accounts/{id}', { params: { id } }, x.context());
  await x.clock.advance(1000);
  assert.equal(x.auth.google.count.revocations, 0);
  assert.equal((await x.cloud.search(whole, { words: ['rent'] }, 20)).hits.length, 3);
});
