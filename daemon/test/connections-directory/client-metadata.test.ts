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
import { NOW, lab } from '../support/directory-lab.ts';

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
