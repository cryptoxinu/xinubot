import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { onCardAnswer } from '../../src/gateway/mount.ts';
import type { CardContent } from '../../src/store/index.ts';
import { triesModule } from '../../src/tries/module.ts';
import { unlockModule } from '../../src/unlock/module.ts';
import { putCard } from '../support/cards.ts';
import { OpenApp } from '../support/open-app.ts';
import { paired } from '../support/paired.ts';

const LAKE = `dev_${'66'.padStart(26, '0')}`;
const card = (kind: 'house' | 'do'): CardContent => ({
  kind: 'house',
  body: {
    ...{ line: 'In which house?', parts: [] },
    ask: { kind, homes: [{ name: 'Home' }, { home: LAKE, name: 'Lake house' }], parts: [], set: [] },
  },
});

test('unlock.house_choice: the open app proves the very house that was chosen, on that card', async (t) => {
  const heard: boolean[] = [];
  const { g, phone } = await paired(t, {
    modules: [triesModule(), unlockModule()],
    wire: () =>
      onCardAnswer('house', (_, __, ___, c) => {
        heard.push(c.provedAnswer === true);
        return 'stays';
      }),
  });
  const app = new OpenApp(phone, () => g.clock.now());
  await app.open();
  const [id, other, plain] = (['house', 'house', 'do'] as const).map((k) => putCard(g, g.thread(), card(k)));
  assert.ok(id !== undefined && other !== undefined && plain !== undefined);
  const answer: JsonObject = { action: 'house', home: LAKE };
  interface About {
    card?: string;
    answer?: JsonObject;
  }
  const taps = (on: string, about: About = {}): Promise<JsonObject> => {
    const op = randomUUID();
    const session = app.proof(op, about.card ?? on, about.answer ?? answer);
    return phone.call('POST', `/cards/${on}/answer`, { clientOpId: op, answer, session });
  };
  await taps(id);
  assert.deepEqual(heard, [true]);
  // A proof of another house, of none, or of another card is no proof of this one.
  const wrong: About[] = [
    { answer: { action: 'house' } },
    { answer: { action: 'house', home: phone.id } },
    { card: other },
  ];
  for (const about of wrong) await assert.rejects(taps(id, about), { code: 'bad_signature' });
  assert.deepEqual(heard, [true]);
  // Without a proof it is an answer like any other, and is not taken for a proved one. Nor is that of another button.
  await phone.answer(id, answer);
  await taps(plain);
  assert.deepEqual(heard, [true, false, false]);
});
