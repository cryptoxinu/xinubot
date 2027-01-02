import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { WAIT_MS } from '../../src/gateway/place.ts';
import { turnOn } from '../support/choice.ts';
import { startFixtureWeb } from '../support/fixture-web.ts';
import { PLACES, openServices, place } from '../support/lookup-answers.ts';
import { type ScriptedDevice, until } from '../support/scripted-client.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

/** Where the phone is, as it says it for a place near by. Its digits stand nowhere else in these tests. */
const HERE = { lat: 51.54, lon: -0.14 };
const TRACE = /51\.54(?![\d.])|-0\.14(?![\d.])/;
const nearMe: Turn = {
  events: [
    {
      tool_call: {
        name: 'tool_call',
        args: { op: 'call', name: 'places', operation: 'find', args: { kind: 'cafe', nearMe: true } },
      },
    },
    { stop: 'tool_calls' },
  ],
};
const says: Turn = { events: [{ text: 'Café Central [s1].' }, { stop: 'end' }] };

async function lab(t: TestContext, turns: Turn[] = [nearMe, says]) {
  const web = await startFixtureWeb(t);
  openServices(web, { places: () => [place('Café Central', { tag: ['amenity', 'cafe'] })] });
  const d = await wholeDaemon(t, turns, { web });
  await turnOn(d);
  const isInFront = ({ id }: ScriptedDevice): boolean =>
    d.host
      .port('presence')
      .active()
      .some((a) => a.deviceId === id);
  const inFront = async (phone: ScriptedDevice): Promise<void> => {
    await phone.connect();
    phone.presence('active');
    await until(() => isInFront(phone), 'the phone is in front');
    await phone.change('PUT', '/owner-place', {
      authority: phone.own({ kind: 'owner_place' }) as unknown as JsonObject,
    });
  };
  const send = async (): Promise<string> =>
    (await d.phone.send(await d.thread(), 'Coffee near me'))['runId'] as string;
  /** The question for the place, when it has reached the phone. */
  const asked = async (phone: ScriptedDevice): Promise<string> => {
    await until(() => phone.frames('place.asked').length > 0, 'the phone is asked where it is');
    return (phone.frames('place.asked')[0]?.frame['payload'] as JsonObject)['askId'] as string;
  };
  const say = (phone: ScriptedDevice, body: JsonObject) => phone.call('POST', '/place/answers', body);
  return { ...{ d, web, isInFront, inFront, send, asked, say }, log: () => d.lines.join('') };
}

test('lookups.near_me: the phone in front says where it is, once, and nothing keeps it', async (t) => {
  const { d, web, inFront, send, asked, say, log } = await lab(t);
  await inFront(d.phone);
  const runId = await send();
  const askId = await asked(d.phone);
  const other = d.device('phone');
  await other.pair(d.host.port('pairing').begin().qr);
  await assert.rejects(say(other, { askId, place: HERE }), { code: 'not_found' }, 'it was not asked');
  await say(d.phone, { askId, place: HERE });
  assert.equal(await d.settled(runId), 'succeeded', d.lines.slice(-8).join(''));
  await assert.rejects(say(d.phone, { askId, place: HERE }), { code: 'not_found' }, 'only once');

  assert.deepEqual(d.rows("SELECT id FROM cards WHERE kind = 'question'"), [], 'the owner is asked nothing');
  assert.equal(web.hits(PLACES), 1, 'the place goes out once');
  for (const { path } of web.asked.filter((a) => a.host.startsWith('nominatim'))) {
    const box = new URL(path, 'https://x.test').searchParams.get('viewbox') ?? '';
    assert.match(box, /^-0\.\d\d?,51\.\d\d?,-0\.\d\d?,51\.\d\d?$/, 'the area around it, and not the spot');
  }

  assert.doesNotMatch(log(), TRACE);
  await d.stop();
  const files = readdirSync(d.root, { recursive: true, withFileTypes: true }).filter((f) => f.isFile());
  for (const f of files) {
    const text = readFileSync(join(f.parentPath, f.name), 'latin1');
    assert.ok(!TRACE.test(text), `${f.name} holds the place`);
  }
});

test('lookups.near_me: what the bot then writes into an address itself is one card with all of it', async (t) => {
  const url = 'https://example.org/find?q=12+High+Street';
  const opens: Turn = {
    events: [
      { tool_call: { name: 'web_fetch', args: { op: 'fetch', urls: [url] } } },
      { stop: 'tool_calls' },
    ],
  };
  const { d, web, inFront, send, asked, say } = await lab(t, [nearMe, opens, says]);
  web.set('/find', { body: '<p>Open until six.</p>' });
  const finds = (): number => web.asked.filter((x) => x.path.startsWith('/find')).length;
  await inFront(d.phone);
  const runId = await send();
  await say(d.phone, { askId: await asked(d.phone), place: HERE });
  assert.equal(await d.settled(runId), 'needs_owner', d.lines.slice(-8).join(''));
  assert.equal(web.hits(PLACES), 1, 'what the owner ordered went without a question');
  const cards = d.rows("SELECT body FROM cards WHERE kind = 'approval'");
  assert.equal(cards.length, 1);
  assert.ok(String(cards[0]?.['body']).includes(url), String(cards[0]?.['body']));
  assert.equal(finds(), 0);
  await d.approve();
  assert.equal(await d.settled(runId, 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
  assert.equal(finds(), 1);
});

test('lookups.near_me: a phone that says nothing, or not where it is, leaves the question to the owner', async (t) => {
  const { d, web, inFront, send, asked, say } = await lab(t);
  await inFront(d.phone);
  const refused = await send();
  await say(d.phone, { askId: await asked(d.phone) });
  assert.equal(await d.settled(refused), 'needs_owner');
  assert.match(
    String(d.rows("SELECT body FROM cards WHERE kind = 'question'")[0]?.['body']),
    /Near which place\?/,
  );
  assert.equal(web.hits(PLACES), 0);
});

test('lookups.near_me: a phone that is silent is waited for no longer than its time', async (t) => {
  const { d, inFront, send, asked, say } = await lab(t);
  await inFront(d.phone);
  const runId = await send();
  const askId = await asked(d.phone);
  await d.waited(WAIT_MS);
  assert.equal(await d.settled(runId), 'needs_owner');
  await assert.rejects(say(d.phone, { askId, place: HERE }), { code: 'not_found' });
});

test('lookups.near_me: a phone that lies in a pocket is not asked', async (t) => {
  const { d, isInFront, inFront, send } = await lab(t);
  await inFront(d.phone);
  d.phone.presence('idle');
  await until(() => !isInFront(d.phone), 'the phone is put away');
  assert.equal(await d.settled(await send()), 'needs_owner');
  assert.equal(d.phone.frames('place.asked').length, 0);
});
