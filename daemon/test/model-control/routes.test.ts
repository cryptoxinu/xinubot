import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { randomUUID } from 'node:crypto';
import { ScriptedClients, type ScriptedDevice } from '../support/scripted-client.ts';
import {
  BEHIND,
  MAKES_ADA,
  SECOND,
  fails,
  fixed,
  madeAda,
  main,
  refused,
  says,
  second,
  sign,
  threadOf,
  twoModels,
} from '../support/two-models.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';
import { NONE } from '../../src/tools/labels.ts';

const TALK = { role: 'talk' } as const;
const preview = (by: ScriptedDevice, more: JsonObject = {}): Promise<JsonObject> =>
  by.change('POST', '/models/everyone/preview', {
    ...TALK,
    choice: fixed(second),
    keepPerBot: false,
    ...more,
  });
const apply = (by: ScriptedDevice, { id, digest }: JsonObject): Promise<JsonObject> =>
  by.change('POST', '/models/everyone/apply', { id: id ?? '', digest: digest ?? '' });
const undo = (by: ScriptedDevice, id: unknown): Promise<JsonObject> =>
  by.change('POST', '/models/everyone/undo', { id: String(id) });
const choose = (by: ScriptedDevice, body: JsonObject): Promise<JsonObject> =>
  by.change('POST', '/models/choice', { ...TALK, ...body });
const read = (by: ScriptedDevice, query: string): Promise<JsonObject> =>
  by.call('GET', `/models/choice?${query}`);
const models = (a: JsonObject): string[] =>
  ((a['resolved'] as { chosen: { model: string }[] }).chosen ?? []).map((r) => r.model);
const another = (t: Parameters<typeof twoModels>[0], d: WholeDaemon): Promise<ScriptedDevice> =>
  new ScriptedClients(t, { port: d.port, clock: d.host.clock })
    .device('phone')
    .pair(d.host.port('pairing').begin().qr);

test('everyone: a change for everyone has one way, by its preview, and so has taking it away', async (t) => {
  const d = await twoModels(t, []);
  for (const body of [{ scope: 'everyone', choice: fixed(second) }, { scope: 'everyone' }])
    await assert.rejects(choose(d.phone, body), (e: unknown) => {
      assert.ok(refused('invalid_argument')(e));
      assert.match(String(e), /POST \/models\/everyone\/preview/);
      return true;
    });
  assert.deepEqual(d.rows('SELECT 1 FROM model_choices'), []);
  await apply(d.phone, await preview(d.phone));
  assert.deepEqual((await read(d.phone, 'role=talk&scope=everyone'))['current'], fixed(second));
  const shown = await d.phone.change('POST', '/models/everyone/preview', { ...TALK, keepPerBot: true });
  assert.deepEqual(
    (shown['lines'] as JsonObject[]).map((l) => [l['space'], l['from'], l['to']]),
    [
      ['work', 'second', null],
      ['personal', 'second', 'main'],
    ],
  );
  const { changeId } = await apply(d.phone, shown);
  assert.equal((await read(d.phone, 'role=talk&scope=everyone'))['current'], null);
  await undo(d.phone, changeId);
  assert.deepEqual((await read(d.phone, 'role=talk&scope=everyone'))['current'], fixed(second));
});

test('stronger: a bot is offered the model for writing with what a day of it costs more, until it talks with it', async (t) => {
  const d = await twoModels(t, [], [{ ...SECOND, role: 'writing' }]);
  const bot = 'role=talk&scope=bot&id=primary&space=personal';
  const { stronger } = (await read(d.phone, bot)) as { stronger?: JsonObject };
  assert.deepEqual([stronger?.['provider'], stronger?.['model']], [second.provider, second.model]);
  assert.equal(typeof stronger?.['extraDayMicro'], 'number');
  assert.equal((await read(d.phone, 'role=talk&scope=everyone'))['stronger'], undefined);
  await choose(d.phone, { scope: 'bot', id: 'primary', choice: fixed(second) });
  const after = await read(d.phone, bot);
  assert.deepEqual([after['current'], after['stronger']], [fixed(second), undefined]);
});

test('choice: a talk, a bot and everyone, the narrow before the wide, and each is taken away again', async (t) => {
  const d = await twoModels(t, [says('other'), says('fake'), says('other'), says('fake')]);
  const { phone } = d;
  const id = await d.thread();
  await apply(phone, await preview(phone));
  await d.ask(id, 'One');
  await choose(phone, { scope: 'bot', id: 'primary', choice: fixed(main) });
  await d.ask(id, 'Two');
  await choose(phone, { scope: 'thread', id, choice: fixed(second) });
  const there = await read(phone, `role=talk&scope=thread&id=${id}`);
  assert.deepEqual([there['current'], models(there)], [fixed(second), ['second']]);
  assert.equal((there['resolved'] as JsonObject)['from'], 'thread');
  await d.ask(id, 'Three');
  for (const place of [
    { scope: 'thread', id },
    { scope: 'bot', id: 'primary' },
  ])
    assert.equal((await choose(phone, place))['choice'], null);
  await apply(phone, await phone.change('POST', '/models/everyone/preview', { ...TALK, keepPerBot: false }));
  const after = await read(phone, `role=talk&scope=thread&id=${id}`);
  assert.deepEqual([after['current'], (after['resolved'] as JsonObject)['from']], [null, 'set_up']);
  await d.ask(id, 'Four');
  d.script.check();
});

test('choice: for one message, sent with it, and the next one has what it had before', async (t) => {
  const d = await twoModels(t, [says('other'), says('fake')]);
  const id = await d.thread();
  const clientOpId = randomUUID();
  await choose(d.phone, { scope: 'message', id: clientOpId, choice: fixed(second) });
  const { runId } = await d.phone.send(id, 'Only this one', { clientOpId });
  assert.equal(await d.settled(runId as string), 'succeeded');
  await d.ask(id, 'And this');
  const [message] = d.rows('SELECT id FROM messages WHERE client_op_id = ?', clientOpId);
  await assert.rejects(
    choose(d.phone, { scope: 'message', id: String(message?.['id']), choice: fixed(main) }),
    refused('conflict'),
  );
  d.script.check();
});

test('choice: one for a message that a phone could not send for two days is still there when it comes', async (t) => {
  const d = await twoModels(t, [says('other')]);
  const id = await d.thread();
  const clientOpId = randomUUID();
  await choose(d.phone, { scope: 'message', id: clientOpId, choice: fixed(second) });
  const hours = 47 * 60 * 60_000;
  d.store.tx((tx) => tx.prepare('UPDATE model_choices SET updated_at = updated_at - ?').run([hours]));
  await choose(d.phone, { scope: 'thread', id: await d.thread(), choice: fixed(second) });
  const { runId } = await d.phone.send(id, 'Only this one', { clientOpId });
  assert.equal(await d.settled(runId as string), 'succeeded');
  d.script.check();
});

test('choice: for a space it waits for the signature, and is gone again the same way', async (t) => {
  const d = await twoModels(t, [says('fake'), says('other'), says('fake')]);
  const id = await d.thread();
  const space = { scope: 'space', id: 'personal' };
  const asked = await choose(d.phone, { ...space, choice: fixed(second) });
  assert.equal(asked['choice'], null);
  assert.equal(typeof asked['pendingId'], 'string');
  await d.ask(id, 'One');
  assert.equal(await sign(d), asked['pendingId']);
  assert.deepEqual((await read(d.phone, 'role=talk&scope=space&id=personal'))['current'], fixed(second));
  await d.ask(id, 'Two');
  await choose(d.phone, space);
  await sign(d);
  await d.ask(id, 'Three');
  d.script.check();
});

test('choice: what a new entry of a provider says nothing of stays chosen for the space', async (t) => {
  const d = await twoModels(t, []);
  await choose(d.phone, { scope: 'space', id: 'personal', choice: fixed(second) });
  await sign(d);
  const [row] = d.rows(
    "SELECT value FROM policy_items WHERE kind = 'provider_entry' AND key = 'personal/other' AND state = 'in_force'",
  );
  const { chosen, ...rest } = JSON.parse(String(row?.['value'])) as JsonObject;
  assert.ok(chosen !== undefined);
  const value = { ...rest, dataClasses: ['public', 'personal', 'work'] };
  await d.phone.change('POST', '/policy/pending', {
    items: [{ kind: 'provider_entry', key: 'personal/other', value }],
  });
  await sign(d);
  assert.deepEqual((await read(d.phone, 'role=talk&scope=space&id=personal'))['current'], fixed(second));
});

test('choice: only what works is offered, and the rest is refused by its name', async (t) => {
  const d = await twoModels(t, []);
  const id = await d.thread();
  const { can } = await read(d.phone, `role=talk&scope=thread&id=${id}`);
  const { scopes, roles, models: offered } = can as Record<string, unknown[]>;
  assert.deepEqual(scopes, ['message', 'thread', 'bot', 'space', 'everyone']);
  assert.deepEqual(roles, ['talk', 'write_out', 'background', 'vision']);
  assert.deepEqual(
    offered?.map((o) => (o as { label: string }).label),
    ['main', 'second'],
  );
  for (const [body, code] of [
    [{ scope: 'automation', id: 'aut_1', choice: fixed(second) }, 'unsupported'],
    [{ scope: 'thread', id: 'thr_none', choice: fixed(second) }, 'not_found'],
    [{ scope: 'bot', id: 'nobody', choice: fixed(second) }, 'not_found'],
    [{ scope: 'bot', choice: fixed(second) }, 'invalid_argument'],
    [{ scope: 'thread', id, choice: fixed({ provider: 'other', model: 'third' }) }, 'invalid_argument'],
    [{ scope: 'thread', id, choice: fixed(second, second) }, 'invalid_argument'],
    [{ scope: 'thread', id, choice: fixed() }, 'invalid_argument'],
    [{ scope: 'thread', id, role: 'vision', choice: fixed(second) }, 'invalid_argument'],
    [{ scope: 'space', id: 'work', choice: fixed(second) }, 'provider_not_allowed'],
  ] as [JsonObject, string][])
    await assert.rejects(choose(d.phone, body), refused(code), JSON.stringify(body));
  await assert.rejects(read(d.phone, 'role=talk&scope=automation&id=aut_1'), refused('unsupported'));
  assert.equal(d.rows('SELECT 1 FROM model_choices').length, 0);
});

test('choice: a talk that holds something of another space offers no model that only its own space may use', async (t) => {
  const d = await twoModels(t, []);
  const id = await d.thread();
  await choose(d.phone, { scope: 'thread', id, choice: fixed(second) });
  const shown = async () => {
    const a = await read(d.phone, `role=talk&scope=thread&id=${id}`);
    const { can, resolved } = a as unknown as {
      can: { models: { label: string; not?: unknown }[] };
      resolved: { now?: { model: string } };
    };
    return [can.models.map((m) => m.label), resolved.now?.model];
  };
  assert.deepEqual(await shown(), [['main', 'second'], 'second']);
  // Only what Work has signed for may see this from now on, and that is no model at all.
  d.store.tx((tx) => d.host.port('labels').add(tx, id, { ...NONE, spaces: ['work'] }, ''));
  assert.deepEqual(await shown(), [[], undefined]);
  await choose(d.phone, { scope: 'thread', id });
  await assert.rejects(
    choose(d.phone, { scope: 'thread', id, choice: fixed(second) }),
    refused('provider_not_allowed'),
  );
});

test('everyone: all spaces of all bots are shown, it holds as shown, and one undo gives all of it back', async (t) => {
  const d = await twoModels(t, [...MAKES_ADA, says('other'), says('fake')]);
  await madeAda(d);
  await choose(d.phone, { scope: 'bot', id: 'ada', choice: fixed(main) });
  const file = async (): Promise<unknown> =>
    (await d.phone.call('GET', '/home/file?path=bots%2Fada%2FBOT.yaml'))['text'];
  const before = await file();
  const shown = await preview(d.phone);
  assert.deepEqual(
    (shown['lines'] as JsonObject[]).map((l) => [l['bot'], l['space'], l['from'], l['to'], l['blocked']]),
    [
      ['primary', 'work', null, null, 'this space may not use it'],
      ['primary', 'personal', 'main', 'second', undefined],
      ['ada', 'personal', 'main', 'second', undefined],
    ],
  );
  const { changeId } = await apply(d.phone, shown);
  const atAda = await threadOf(d, 'ada');
  await d.ask(atAda, 'One');
  assert.deepEqual((await undo(d.phone, changeId))['left'], []);
  assert.equal(await file(), before);
  await d.ask(atAda, 'Two');
  await assert.rejects(undo(d.phone, changeId), refused('conflict'));
  d.script.check();
});

test('everyone: the same model through another sign-in is a change, and each side says which one it is', async (t) => {
  const third = { id: 'C', label: 'Key three', slug: 'third', wire: 'openai', model: 'second' } as const;
  const d = await twoModels(t, [], [SECOND, third]);
  const personal = async (provider: string): Promise<unknown[]> => {
    const shown = await preview(d.phone, { choice: fixed({ provider, model: 'second' }) });
    await apply(d.phone, shown);
    const line = (shown['lines'] as JsonObject[]).find((l) => l['space'] === 'personal');
    return [line?.['from'], line?.['to']];
  };
  assert.deepEqual(await personal('other'), ['main', 'second']);
  const [one, two] = ['second (Another key)', 'second (Key three)'];
  assert.deepEqual(await personal('third'), [one, two]);
  assert.deepEqual(await personal('other'), [two, one]);
  assert.deepEqual(await personal('other'), ['second', 'second'], 'nothing changes');
});

test('undo: a bot has its spare models back, with what the owner wrote beside them', async (t) => {
  const d = await twoModels(t, [...MAKES_ADA, says('other')]);
  await madeAda(d);
  const path = 'bots/ada/BOT.yaml';
  const file = async (): Promise<{ text: string; commit: string }> =>
    (await d.phone.call('GET', `/home/file?path=${encodeURIComponent(path)}`)) as never;
  const made = await file();
  const text = `${made.text}\n# Only when the others are out.\nmodel:\n  fallback: [other/second] # the cheap one\n`;
  await d.phone.change('POST', '/home/file', { path, text, baseCommit: made.commit });
  const own = (await file()).text;

  const { changeId } = await choose(d.phone, { scope: 'bot', id: 'ada', choice: fixed(second) });
  await d.ask(await threadOf(d, 'ada'), 'One');
  await undo(d.phone, changeId);
  assert.equal((await file()).text, own);

  // The same when the bot was one of all, and something else of it has been changed since.
  await choose(d.phone, { scope: 'bot', id: 'ada', choice: fixed(main) });
  const chosen = (await file()).text;
  const all = await apply(d.phone, await preview(d.phone));
  const since = await file();
  const renamed = since.text.replace('name: Ada', 'name: Ada B');
  await d.phone.change('POST', '/home/file', { path, text: renamed, baseCommit: since.commit });
  assert.deepEqual((await undo(d.phone, all['changeId']))['left'], []);
  assert.equal((await file()).text, chosen.replace('name: Ada', 'name: Ada B'));
  d.script.check();
});

test('undo: spare models that were added since stay, and the bot is named as one that keeps its own', async (t) => {
  const d = await twoModels(t, MAKES_ADA);
  await madeAda(d);
  const path = 'bots/ada/BOT.yaml';
  const file = async (): Promise<{ text: string; commit: string }> =>
    (await d.phone.call('GET', `/home/file?path=${encodeURIComponent(path)}`)) as never;
  /** Without a first model, so for a choice of one nothing has changed. */
  const addSpare = async (): Promise<string> => {
    const { text, commit } = await file();
    const added = `${text.trimEnd()}\nmodel:\n  fallback: [other/second]\n`;
    await d.phone.change('POST', '/home/file', { path, text: added, baseCommit: commit });
    return (await file()).text;
  };
  await choose(d.phone, { scope: 'bot', id: 'ada', choice: fixed(main) });
  const all = await apply(d.phone, await preview(d.phone));
  const own = await addSpare();
  assert.deepEqual((await undo(d.phone, all['changeId']))['left'], ['ada']);
  assert.equal((await file()).text, own);

  // The same for a change of this bot alone.
  await choose(d.phone, { scope: 'bot', id: 'ada', choice: fixed(main) });
  const { changeId } = await choose(d.phone, { scope: 'bot', id: 'ada' });
  assert.doesNotMatch((await file()).text, /fallback/);
  const again = await addSpare();
  await assert.rejects(undo(d.phone, changeId), refused('conflict'));
  assert.equal((await file()).text, again);
});

test('everyone: bots that keep their own are shown to keep it, and an undo leaves what was chosen since', async (t) => {
  const d = await twoModels(t, MAKES_ADA);
  await madeAda(d);
  await choose(d.phone, { scope: 'bot', id: 'ada', choice: fixed(main) });
  const kept = await preview(d.phone, { keepPerBot: true });
  assert.equal((kept['lines'] as JsonObject[]).find((l) => l['bot'] === 'ada')?.['keeps'], 'bot');

  const { changeId } = await apply(d.phone, await preview(d.phone));
  await choose(d.phone, { scope: 'bot', id: 'ada', choice: fixed(second, main) });
  assert.deepEqual((await undo(d.phone, changeId))['left'], ['ada']);
  assert.deepEqual((await read(d.phone, 'role=talk&scope=bot&id=ada'))['current'], fixed(second, main));
});

test('everyone: a bot, a choice or a model that has changed since it was shown refuses it', async (t) => {
  const d = await twoModels(t, MAKES_ADA);
  const changes: Record<string, () => Promise<unknown>> = {
    'a new bot': () => madeAda(d),
    'a choice': () => choose(d.phone, { scope: 'bot', id: 'ada', choice: fixed(second) }),
    'a model': () =>
      Promise.resolve(
        d.store.tx((tx) =>
          tx
            .prepare(
              "UPDATE accounts SET config = json_set(config, '$.provider.models[0].contextTokens', 100000) WHERE label = 'Another key'",
            )
            .run([]),
        ),
      ),
    'an archived bot': () => d.phone.change('POST', '/bots/ada/archive', { archived: true }),
  };
  for (const [name, change] of Object.entries(changes)) {
    const shown = await preview(d.phone);
    await change();
    await assert.rejects(apply(d.phone, shown), refused('conflict'), name);
    assert.equal(d.rows("SELECT 1 FROM model_choices WHERE scope_kind = 'everyone'").length, 0, name);
  }
  const shown = await preview(d.phone);
  await assert.rejects(apply(d.phone, { ...shown, digest: '0'.repeat(64) }), refused('conflict'));
  await assert.rejects(apply(d.phone, { ...shown, id: 'none' }), refused('not_found'));
  await apply(d.phone, shown);
});

test('everyone: of two devices at once one is told that it holds, and the other that something has changed', async (t) => {
  const d = await twoModels(t, []);
  const other = await another(t, d);
  const shown = await Promise.all([preview(d.phone), preview(other, { choice: fixed(main) })]);
  const ends = await Promise.allSettled([
    apply(d.phone, shown[0]),
    apply(other, shown[1]),
    apply(other, shown[0]),
  ]);
  assert.equal(ends.filter((e) => e.status === 'fulfilled').length, 1);
  for (const e of ends) if (e.status === 'rejected') assert.ok(refused('conflict')(e.reason));
  assert.equal(d.rows("SELECT 1 FROM model_changes WHERE state = 'applied'").length, 1);
  const { id } = d.rows("SELECT id FROM model_changes WHERE state = 'applied'")[0] ?? {};
  const back = await Promise.allSettled([undo(d.phone, id), undo(other, id)]);
  assert.equal(back.filter((e) => e.status === 'fulfilled').length, 1);
  assert.equal(d.rows('SELECT 1 FROM model_choices').length, 0);
});

test('gone: with a bot goes what was chosen for it, and the way back to it', async (t) => {
  const d = await twoModels(t, MAKES_ADA);
  await madeAda(d);
  await choose(d.phone, { scope: 'bot', id: 'ada', choice: fixed(main) });
  const { changeId } = await apply(d.phone, await preview(d.phone));
  await preview(d.phone);
  const steps = (): unknown[] =>
    d
      .rows("SELECT s.value ->> '$.scope' AS x FROM model_changes, json_each(steps) s ORDER BY x")
      .map((r) => r['x']);
  assert.deepEqual(steps(), ['bot', 'bot', 'everyone']);
  await d.phone.change('POST', '/bots/ada/archive', { archived: true });
  await d.phone.change('DELETE', '/bots/ada', { keepKnowledge: false });
  assert.deepEqual(steps(), ['everyone']);
  assert.equal(d.rows("SELECT 1 FROM model_changes WHERE state = 'shown'").length, 0);
  assert.deepEqual((await undo(d.phone, changeId))['left'], []);
});

test('private: what is chosen in a talk of one device is hidden from another', async (t) => {
  const d = await twoModels(t, []);
  const other = await another(t, d);
  const id = await d.thread();
  d.store.tx((tx) => tx.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([d.phone.id, id]));
  await choose(d.phone, { scope: 'thread', id, choice: fixed(second) });
  await assert.rejects(read(other, `role=talk&scope=thread&id=${id}`), refused('not_found'));
  await assert.rejects(choose(other, { scope: 'thread', id, choice: fixed(main) }), refused('not_found'));
});

test('usage: for each sign-in and bot today, this month, what is left, and "unknown" where nobody knows', async (t) => {
  const d = await twoModels(t, [says('fake'), fails(), says('other')], [BEHIND]);
  const id = await d.thread();
  type View = { profiles: Record<string, JsonObject | string | number>[]; bots: JsonObject[] };
  const view = async (): Promise<View> => (await d.phone.call('GET', '/models/usage')) as unknown as View;
  const used = (x: unknown): number => (x as { requests: number }).requests;
  const empty = await view();
  assert.deepEqual(
    empty.profiles.map((p) => [p['label'], p['left'], used(p['today'])]),
    [
      ['A key', 'unknown', 0],
      [SECOND.label, 'unknown', 0],
    ],
  );

  d.server.headers = {
    'anthropic-ratelimit-requests-limit': '50',
    'anthropic-ratelimit-requests-remaining': '49',
  };
  await d.ask(id, 'One');
  d.server.headers = {};
  await d.phone.change('POST', '/prices', {
    entry: { kind: 'credit', provider: 'other', loadedMicro: 5_000_000 },
  });
  await d.ask(id, 'Two');
  const [first, behind] = (await view()).profiles;
  assert.deepEqual((first?.['left'] as JsonObject)['requests'], { left: 49, of: 50 });
  assert.ok(Number(first?.['freeAt']) > d.host.clock.now(), 'when it is free again');
  assert.equal(behind?.['freeAt'], undefined);
  assert.equal(used(behind?.['month']), 1);
  assert.match(JSON.stringify(behind?.['left']), /redit/);
  const { bots } = await view();
  assert.equal(bots[0]?.['bot'], 'primary');
  assert.equal(used(bots[0]['today']), used(first?.['today']) + used(behind?.['today']));

  d.later(40 * 24 * 60 * 60_000);
  assert.deepEqual(
    (await view()).profiles.map((p) => used(p['month'])),
    [0, 0],
  );
});
