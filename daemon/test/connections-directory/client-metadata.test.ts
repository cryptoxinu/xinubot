import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { DOCUMENT_ADDRESS, documentAt } from '../../src/connections/client-metadata.ts';
import { LOOPBACK_PORTS } from '../../src/connections/oauth.ts';
import { refused } from '../support/connections-start.ts';
import { rawEntry } from '../support/directory.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import { NOTHING, NOW, lab, leftBy } from '../support/directory-lab.ts';

const AT = 'https://docs.example.com/oauth/client.json';
const PLACE = 'docs.example.com/oauth/client.json';

test('client_metadata.equal: what is published for the sign-ins is letter by letter what the daemon says it is', () => {
  const file = join(import.meta.dirname, '../../../site/oauth/client.json');
  // Without an address there is nothing to publish, and nothing that could be mistaken for it.
  if (DOCUMENT_ADDRESS === null) assert.equal(existsSync(file), false);
  else assert.equal(readFileSync(file, 'utf8'), documentAt(DOCUMENT_ADDRESS));
  const doc = JSON.parse(documentAt(AT)) as JsonObject;
  assert.equal(doc['client_id'], AT);
  assert.deepEqual(
    doc['redirect_uris'],
    LOOPBACK_PORTS.map((p) => `http://127.0.0.1:${String(p)}`),
  );
  assert.equal(doc['token_endpoint_auth_method'], 'none');
  assert.doesNotMatch(documentAt(AT), /secret/);
});

const takes = { client_id_metadata_document_supported: true };
async function withDocument(t: Parameters<typeof lab>[0], registers: boolean) {
  const l = await lab(t, rawEntry(NOW, { registration: 'metadata_document' }), {
    ...{ desk: { registers }, document: AT },
  });
  l.desk.metadata = { ...l.desk.metadata, ...takes };
  l.desk.auth.clients.set(AT, null);
  l.x.web.set(PLACE, { type: 'application/json', body: documentAt(AT) });
  return l;
}

test('client_metadata.equal: a server that knows programs by their document gets the address of ours', async (t) => {
  const { x, desk, add, signIn } = await withDocument(t, true);
  const { id } = await add();
  const { url } = await x.open(id);
  assert.equal(new URL(url).searchParams.get('client_id'), AT);
  await signIn(id);
  await x.sign(id);
  assert.deepEqual([(await x.view(id)).words, desk.registered.length], ['working', 0]);
  // The removal names the same program, or the service would not know whose access it ends.
  await x.route('DELETE /accounts/{id}', { params: { id }, body: {} });
  await x.gone();
  assert.equal(desk.auth.alive(sam).length, 0);
});

const wrong: [string, Parameters<Awaited<ReturnType<typeof lab>>['x']['web']['set']>[1]][] = [
  ['is not there', { status: 404 }],
  ['leads elsewhere', { status: 302, headers: { location: 'https://b.example.com/client.json' } }],
  ['is of somebody else', { body: documentAt(AT).replace('127.0.0.1:49391', 'evil.example.org') }],
  ['has one more space', { body: `${documentAt(AT)} ` }],
];
for (const [why, answer] of wrong) {
  test(`client_metadata.changed: when it ${why}, this program registers by itself`, async (t) => {
    const { x, desk, add, signIn } = await withDocument(t, true);
    x.web.set(PLACE, answer);
    const { id } = await add();
    const { url } = await x.open(id);
    assert.notEqual(new URL(url).searchParams.get('client_id'), AT);
    assert.equal(desk.registered.length, 1);
    await signIn(id);
    await x.sign(id);
    assert.equal((await x.view(id)).words, 'working');
    // A renewal goes on as the program that signed in, whatever stands there by then.
    x.web.set(PLACE, { body: documentAt(AT) });
    desk.auth.expire();
    await x.job('connections.health');
    assert.equal((await x.view(id)).words, 'working');
  });
  test(`client_metadata.changed: when it ${why} and nobody can register, no sign-in begins`, async (t) => {
    const { x, add } = await withDocument(t, false);
    x.web.set(PLACE, answer);
    const { id } = await add();
    await assert.rejects(x.open(id), refused('client_not_accepted'));
  });
}

for (const isBack of [false, true])
  test(`client_metadata.refused: a program that stood in for the document and is refused is renewed once, ${isBack ? 'by the document that is there again' : 'by a new one'}`, async (t) => {
    const { x, desk, add, signIn } = await withDocument(t, true);
    x.web.set(PLACE, { status: 404 });
    const { id } = await add();
    await signIn(id);
    await x.sign(id);
    const first = x.keychain.bundle(id)?.registration?.['client_id'] ?? assert.fail('nothing was registered');
    if (isBack) x.web.set(PLACE, { type: 'application/json', body: documentAt(AT) });
    // The service forgets it while somebody signs in again.
    const back = desk.auth.consent((await x.open(id)).url, { as: sam });
    desk.auth.clients.delete(first);
    desk.auth.clients.set('somebody-else', null);
    await assert.rejects(x.finish(id, back), refused('client_not_accepted'));
    // What works goes on as it was until the new sign-in is in force.
    assert.equal(x.keychain.bundle(id)?.registration?.['client_id'], first);
    assert.equal((await x.view(id)).words, 'working');
    const { url } = await x.open(id);
    assert.equal(x.keychain.bundle(id)?.registration?.['client_id'], first);
    const now = new URL(url).searchParams.get('client_id');
    assert.notEqual(now, first);
    assert.deepEqual([now === AT, desk.registered.length], [isBack, isBack ? 1 : 2]);
    await x.finish(id, desk.auth.consent(url, { as: sam }));
    await x.rest();
    assert.equal(x.keychain.bundle(id)?.registration?.['client_id'], isBack ? undefined : now);
    // A renewal goes on as the program that signed in last.
    desk.auth.expire();
    assert.equal((await x.check(id)).status, 'connected');
  });

test('client_metadata.none: a build without a document registers in its place, and the row says so', async (t) => {
  const l = await lab(t, rawEntry(NOW, { registration: 'metadata_document' }));
  l.desk.metadata = { ...l.desk.metadata, ...takes };
  const { id } = await l.add();
  const { registration, insteadOfDocument } = l.x.mcp(id).signIn ?? {};
  assert.deepEqual([registration, insteadOfDocument], ['dynamic', true]);
  await l.signIn(id);
  await l.x.sign(id);
  assert.deepEqual([(await l.x.view(id)).words, l.desk.registered.length], ['working', 1]);
});

test('client_metadata.none: where nobody can register either, nothing begins, and no app of the owner is asked for', async (t) => {
  const l = await lab(t, rawEntry(NOW, { registration: 'metadata_document' }), {
    desk: { registers: false },
  });
  l.desk.metadata = { ...l.desk.metadata, ...takes };
  await assert.rejects(l.add(), refused('client_not_accepted'));
  assert.deepEqual(await leftBy(l.x), NOTHING);
});

test('client_metadata.recorded: a service that is recorded to register programs goes on so when it takes documents too', async (t) => {
  const l = await lab(t, rawEntry(NOW), { document: AT });
  l.desk.metadata = { ...l.desk.metadata, ...takes };
  const { id } = await l.add();
  assert.equal(l.x.mcp(id).signIn?.registration, 'dynamic');
  await l.signIn(id);
  await l.x.sign(id);
  assert.deepEqual([(await l.x.view(id)).words, l.desk.registered.length], ['working', 1]);
});
