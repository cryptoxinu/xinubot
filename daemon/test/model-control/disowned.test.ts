import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { ScriptedDevice } from '../support/scripted-client.ts';
import { letIn, notMe, told } from '../support/strangers.ts';
import { fixed, main, second, twoModels } from '../support/two-models.ts';

const TALK = { role: 'talk' } as const;

test('disowned.models: every model that a stranger chose is again the one that the owner had, the last change first', async (t) => {
  const d = await twoModels(t, []);
  const id = await d.thread();
  const choose = (by: ScriptedDevice, body: JsonObject): Promise<JsonObject> =>
    by.change('POST', '/models/choice', { ...TALK, ...body });
  const everyone = async (by: ScriptedDevice, choice: JsonObject): Promise<string> => {
    const shown = await by.change('POST', '/models/everyone/preview', { ...TALK, choice, keepPerBot: false });
    const body = { id: shown['id'] ?? '', digest: shown['digest'] ?? '' };
    return String((await by.change('POST', '/models/everyone/apply', body))['changeId']);
  };
  const now = async (): Promise<unknown[]> => {
    const all: unknown[] = [];
    for (const place of ['scope=everyone', 'scope=bot&id=primary', `scope=thread&id=${id}`])
      all.push((await d.phone.call('GET', `/models/choice?role=talk&${place}`))['current']);
    return all;
  };
  await everyone(d.phone, fixed(main));
  await choose(d.phone, { scope: 'bot', id: 'primary', choice: fixed(main) });
  const before = [fixed(main), fixed(main), null];
  assert.deepEqual(await now(), before);

  const mac = await letIn(d, d.phone);
  await choose(mac, { scope: 'bot', id: 'primary', choice: fixed(second) });
  await choose(mac, { scope: 'thread', id, choice: fixed(second) });
  // It takes the choice of the bot away with it.
  await everyone(mac, fixed(second));
  assert.deepEqual(await now(), [fixed(second), null, fixed(second)]);
  await notMe(d, mac);
  assert.deepEqual(await now(), before);
  // The file of the bot is as it was too, so it is not named.
  assert.deepEqual(told(d).slice(1), ['The models are again those that you had chosen.']);

  // One that the owner has chosen since stays.
  const next = await letIn(d, d.phone);
  await choose(next, { scope: 'thread', id, choice: fixed(second) });
  await choose(d.phone, { scope: 'thread', id, choice: fixed(main) });
  await notMe(d, next);
  assert.deepEqual(await now(), [fixed(main), fixed(main), fixed(main)]);
});
