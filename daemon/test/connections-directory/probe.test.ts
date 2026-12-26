import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { readEntry } from '../../src/connections/directory.ts';
import { expectedOf, isDead, probe } from '../../src/connections/probe.ts';
import { closedEntry, httpOn, keyEntry, rawEntry } from '../support/directory.ts';
import {
  type Answer,
  type Asked,
  type FixtureWeb,
  redirect,
  startFixtureWeb,
} from '../support/fixture-web.ts';

const NOW = 1_800_000_000_000;
const json = (body: JsonObject): Answer => ({ type: 'application/json', body: JSON.stringify(body) });
const RESOURCE = 'a.example.com/.well-known/oauth-protected-resource/mcp';
const ISSUER = 'auth.example.com/.well-known/oauth-authorization-server';
const issuer: JsonObject = {
  ...{ issuer: 'https://auth.example.com', authorization_endpoint: 'https://auth.example.com/authorize' },
  ...{ token_endpoint: 'https://auth.example.com/token', code_challenge_methods_supported: ['S256'] },
  ...{ registration_endpoint: 'https://auth.example.com/register' },
  authorization_response_iss_parameter_supported: true,
};
/** The service as it was recorded. */
function put(web: FixtureWeb): void {
  web.set('a.example.com/mcp', { status: 401, headers: { 'www-authenticate': 'Bearer' } });
  web.set(
    RESOURCE,
    json({ resource: 'https://a.example.com/mcp', authorization_servers: ['https://auth.example.com'] }),
  );
  web.set(ISSUER, json(issuer));
}
async function look(t: TestContext, entry: JsonObject, change: (web: FixtureWeb) => void = () => undefined) {
  const web = await startFixtureWeb(t);
  put(web);
  change(web);
  const { signal } = new AbortController();
  const found = await probe(expectedOf(readEntry(entry)), {
    http: httpOn(t, web),
    server: 'example',
    signal,
  });
  return { web, found, whats: found.faults.map((f) => f.what), dead: isDead(found) };
}

test('directory.probe: a service that is as recorded has no fault, and gets no secret', async (t) => {
  const { web, found, whats } = await look(t, rawEntry(NOW));
  assert.deepEqual(whats, []);
  assert.equal(found.signIn?.issuer, 'https://auth.example.com');
  assert.ok(web.asked.every((a) => a.headers.authorization === undefined && a.headers.cookie === undefined));
  // One question that it has to refuse, and two documents.
  assert.deepEqual(
    web.asked.map((a) => a.method),
    ['POST', 'GET', 'GET'],
  );
});

const changes: [string, (web: FixtureWeb) => void, string[], boolean][] = [
  ['answers anybody', (w) => w.set('a.example.com/mcp', json({})), ['open'], true],
  ['is not there', (w) => w.set('a.example.com/mcp', { status: 404 }), ['no_answer'], true],
  ['is broken', (w) => w.set('a.example.com/mcp', { status: 503 }), ['no_answer'], true],
  ['cuts the line', (w) => w.net.places.clear(), ['no_answer'], true],
  [
    'leads to another origin',
    (w) => w.set('a.example.com/mcp', redirect('https://b.example.com/mcp', 308)),
    ['elsewhere'],
    true,
  ],
  [
    'leads to another address of its own',
    (w) => w.set('a.example.com/mcp', redirect('/mcp/', 308)),
    ['redirect'],
    false,
  ],
  ['publishes no sign-in', (w) => w.set(RESOURCE, { status: 404 }), ['no_sign_in'], true],
  [
    'signs people in elsewhere',
    (w) => {
      w.set(
        RESOURCE,
        json({ resource: 'https://a.example.com/mcp', authorization_servers: ['https://b.example.com'] }),
      );
      w.set(
        'b.example.com/.well-known/oauth-authorization-server',
        json({ ...issuer, issuer: 'https://b.example.com' }),
      );
    },
    ['issuer'],
    true,
  ],
  [
    'has an issuer of another name',
    (w) => w.set(ISSUER, json({ ...issuer, issuer: 'https://b.example.com' })),
    ['issuer'],
    true,
  ],
  [
    'does not protect the code',
    (w) => w.set(ISSUER, json({ ...issuer, code_challenge_methods_supported: ['plain'] })),
    ['no_sign_in'],
    true,
  ],
  [
    'takes no new programs any more',
    (w) => {
      const { registration_endpoint: gone, ...rest } = issuer;
      void gone;
      w.set(ISSUER, json(rest));
    },
    ['registration'],
    false,
  ],
  [
    'does not name itself any more',
    (w) => w.set(ISSUER, json({ ...issuer, authorization_response_iss_parameter_supported: false })),
    ['iss'],
    false,
  ],
];
for (const [why, change, whats, dead] of changes)
  test(`directory.probe: a service that ${why} is told apart`, async (t) => {
    const got = await look(t, rawEntry(NOW), change);
    assert.deepEqual([got.whats, got.dead], [whats, dead]);
    // Wherever it leads, nobody goes there.
    if (whats[0] === 'elsewhere') assert.equal(got.web.hits('b.example.com/mcp'), 0);
  });

/** A server that turns away the question of the present revision with this status, whoever asks it. */
const ofBefore =
  (status: number, toItsOwn: Answer) =>
  (_: number, a: Asked): Answer =>
    (JSON.parse(a.body) as JsonObject)['method'] === 'initialize' ? toItsOwn : { status };
const questions = (web: FixtureWeb) =>
  web.asked
    .filter((a) => a.method === 'POST')
    .map((a) => [(JSON.parse(a.body) as JsonObject)['method'], a.headers.authorization]);
const BOTH = [
  ['server/discover', undefined],
  ['initialize', undefined],
];

for (const status of [400, 404, 405, 413, 415, 422])
  test(`directory.probe: a server that refuses the new question with ${String(status)} is asked the way it knows`, async (t) => {
    for (const entry of [rawEntry(NOW), keyEntry(NOW)]) {
      const put = (its: Answer) => look(t, entry, (w) => w.set('a.example.com/mcp', ofBefore(status, its)));
      const asks = await put({ status: 401 });
      assert.deepEqual([asks.whats, asks.dead, questions(asks.web)], [[], false, BOTH]);
      const open = await put(json({}));
      assert.deepEqual([open.whats, open.dead], [['open'], true]);
      const gone = await put({ status });
      assert.deepEqual([gone.whats, gone.dead], [['no_answer'], true]);
    }
  });

test('directory.probe: what says something about this moment or about who asks is no reason for a second question', async (t) => {
  for (const [status, whats] of [
    [401, []],
    [403, []],
    [408, ['no_answer']],
    [429, ['no_answer']],
    [503, ['no_answer']],
  ] as const) {
    const got = await look(t, rawEntry(NOW), (w) =>
      w.set('a.example.com/mcp', ofBefore(status, { status: 401 })),
    );
    assert.deepEqual([got.whats, questions(got.web)], [whats, [BOTH[0]]], String(status));
  }
});

test('directory.probe: a service with a key refuses without one, and no sign-in is looked for', async (t) => {
  const { web, whats } = await look(t, keyEntry(NOW));
  assert.deepEqual([whats, web.asked.length], [[], 1]);
  const open = await look(t, keyEntry(NOW), (w) => w.set('a.example.com/mcp', json({})));
  assert.deepEqual([open.whats, open.dead], [['open'], true]);
  // A key goes to the one address that was looked at.
  const led = await look(t, keyEntry(NOW), (w) => w.set('a.example.com/mcp', redirect('/v2', 307)));
  assert.deepEqual([led.whats, led.dead], [['elsewhere'], true]);
});

test('directory.probe: of a closed service only its page is looked at', async (t) => {
  const page = 'docs.example.com/mcp';
  const there = await look(t, closedEntry(NOW), (w) => w.set(page, { body: 'We take no programs.' }));
  assert.deepEqual([there.whats, there.web.asked.map((a) => a.host)], [[], ['docs.example.com']]);
  const gone = await look(t, closedEntry(NOW));
  assert.deepEqual(gone.whats, ['no_answer']);
});
