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

/** Where the phone is. Its digits stand nowhere else in these tests. */
const HERE = { lat: 51.537_391, lon: -0.141_827 };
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

async function lab(t: TestContext) {
  const web = await startFixtureWeb(t);
  openServices(web, { places: () => [place('Café Central', { tag: ['amenity', 'cafe'] })] });
  const d = await wholeDaemon(t, [nearMe, says], { web });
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
  // Close by first, and then in a wider area.
  assert.ok(web.hits(PLACES) > 0);
  for (const { path } of web.asked.filter((a) => a.host.startsWith('nominatim'))) {
    const box = new URL(path, 'https://x.test').searchParams.get('viewbox') ?? '';
    assert.match(box, /^-0\.\d\d?,51\.\d\d?,-0\.\d\d?,51\.\d\d?$/, 'the area around it, and not the spot');
  }

  assert.doesNotMatch(log(), /51\.537|0\.1418/);
  await d.stop();
  const files = readdirSync(d.root, { recursive: true, withFileTypes: true }).filter((f) => f.isFile());
  for (const f of files) {
    const bytes = readFileSync(join(f.parentPath, f.name));
    assert.ok(!bytes.includes('51.5373') && !bytes.includes('0.14182'), `${f.name} holds the place`);
  }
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
