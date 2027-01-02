import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { ApprovalCard, JsonObject } from '@xinu/proto';
import { EffectNotApplied } from '../../src/engine/types.ts';
import { ownDescription, textOfOwn } from '../../src/house/describe/own.ts';
import { Describing } from '../../src/house/describing.ts';
import type { ToolContext } from '../../src/tools/types.ts';
import { turnOn } from '../support/choice.ts';
import { type Journey, app, journey } from '../support/connections-journey.ts';
import { until } from '../support/model-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import {
  HALDEN,
  KEY,
  but,
  call,
  connected,
  connects,
  copyIn,
  describe,
  hands,
  keptIn,
  says,
  saysWhat,
  services,
  signs,
  takesAway,
  unread,
} from './support/own.ts';
import { act, now, view } from './support/with-daemon.ts';

const DAY = 24 * 60 * 60_000;
type Daemon = Journey['d'];
/** The time passes, and the work of the night is done. */
async function nights(d: Daemon, n: number): Promise<void> {
  const ran = (): number =>
    Number(d.rows("SELECT last_run_at AS at FROM system_jobs WHERE name = 'house.upkeep'")[0]?.['at'] ?? 0);
  const at = d.host.clock.now();
  await d.waited(n * DAY);
  await until('the night has passed', () => ran() > at);
}
/** A maker that answers, and a bot that has asked for the signature of the owner. */
async function asked(t: TestContext, turns: Turn[] = [], before?: (d: Daemon) => Promise<unknown>) {
  const j = await journey(t, [describe(HALDEN), ...turns]);
  answersAt(j, 'api.example.com');
  await before?.(j.d);
  const thread = await j.d.thread();
  assert.equal(await j.d.ask(thread, 'I have Halden lamps.'), 'needs_owner', j.d.lines.slice(-8).join(''));
  return { ...j, thread };
}
function answersAt({ web }: Pick<Journey, 'web'>, host: string): void {
  const things = [{ id: 'l1', name: 'Hall lamp', room: 'Hall', on: false, online: true }];
  const json = (body: JsonObject) => ({ type: 'application/json', body: JSON.stringify(body) });
  web.set(`${host}/v1/things`, () => json({ things }));
  web.set(`${host}/v1/things/l1`, () => json({ done: true }));
}

test('daemon.house_own: one tap takes the connector away with its key and the rooms that it named, and the next one is signed and tried anew', async (t) => {
  const elsewhere = but({ origin: 'https://b.example.com' });
  const x = await connected(t, [describe(elsewhere), says('Another one.')]);
  const { d } = x;
  const holdsKey = (): boolean => [...d.mac.secrets.values()].some((v) => v.includes(KEY));
  const rooms = (): string[] => now(d).rooms.map((r) => r.name);
  const file = join(d.root, 'home/house/rooms.json');
  await d.phone.change('PATCH', `/house/parts/${x.lamp().id}`, { newRoom: 'Attic' });
  assert.deepEqual([holdsKey(), await x.tap('on'), rooms()], [true, 'confirmed', ['Hall', 'Attic']]);
  await until('both rooms are in home/', () => readFileSync(file, 'utf8').includes('Attic'));
  assert.match(readFileSync(file, 'utf8'), /Hall/);
  const [last] = d.rows(
    `SELECT c.origin FROM home_changes c JOIN home_paths p ON p.n = c.n WHERE p.path = 'house/rooms.json'
     ORDER BY c.n DESC LIMIT 1`,
  );
  assert.equal(last?.['origin'], 'untrusted', 'the maker has named one of them');
  await takesAway(d, x.id);
  assert.equal(holdsKey(), false);
  assert.deepEqual([await services(d), now(d).parts, keptIn(d)], [[], [], []]);
  await until('its copy is gone', () => !existsSync(copyIn(d)));
  // The room that the owner has named stays theirs.
  assert.deepEqual(rooms(), ['Attic']);
  await until('its room is gone from home/', () => !readFileSync(file, 'utf8').includes('Hall'));

  // No key is left that could go to another host, so the name is free, for a signature.
  answersAt(x, 'b.example.com');
  assert.equal(await d.ask(x.thread, 'They moved.'), 'needs_owner', d.lines.slice(-8).join(''));
  assert.deepEqual(await services(d), []);
  await signs(d);
  await connects(d);
  await until('the lamp of the new one is there', () => now(d).parts.length === 1);
  assert.equal(x.lamp().class, 'guarded', 'what was said of the other one says nothing of it');
  await saysWhat(d);
  assert.deepEqual([x.lamp().untried, await x.byBot('on')], [true, 'refused']);
  assert.deepEqual([await x.tap('on'), await x.byBot('off')], ['confirmed', 'confirmed']);
});

test('daemon.house_own: what the check takes no more goes all the same, with its account', async (t) => {
  const x = await connected(t);
  const { d } = x;
  d.store.tx(unread);
  assert.deepEqual([await services(d), keptIn(d).length], [[], 1]);
  assert.notEqual(await x.tap('on'), 'confirmed');
  await takesAway(d, x.id);
  assert.deepEqual([keptIn(d), now(d).parts, now(d).rooms], [[], [], []]);
  assert.equal(
    [...d.mac.secrets.values()].some((v) => v.includes(KEY)),
    false,
  );
  await until('its copy is gone', () => !existsSync(copyIn(d)));
});

test('daemon.house_own: a connector that nobody has connected goes after 7 days, also one that the check takes no more', async (t) => {
  const { d } = await asked(t, [says('It is described.')]);
  await signs(d);
  d.store.tx(unread);
  await nights(d, 5);
  assert.equal(keptIn(d).length, 1);
  await until('its copy is in home/', () => existsSync(copyIn(d)));
  await nights(d, 3);
  assert.deepEqual(keptIn(d), []);
  await until('its copy is gone', () => !existsSync(copyIn(d)));
});

test('daemon.house_own: what was signed and never connected goes with one button, and with an account it goes by that', async (t) => {
  const { d, thread } = await asked(t, [
    ...[says('It is described.'), describe(HALDEN), says('It is described again.')],
  ]);
  await signs(d);
  const id = 'house_maker.own_halden';
  const isOffered = async (): Promise<unknown> =>
    (await app(d.phone).list()).services.find((s) => s.id === id)?.canRemove;
  const removes = () => d.phone.change('DELETE', `/accounts/${id}`);
  assert.equal(await isOffered(), true);
  await until('its copy is in home/', () => existsSync(copyIn(d)));
  await removes();
  assert.deepEqual([await services(d), keptIn(d)], [[], []]);
  await until('its copy is gone', () => !existsSync(copyIn(d)));
  await assert.rejects(removes(), /not_found/);

  assert.equal(await d.ask(thread, 'After all.'), 'needs_owner', d.lines.slice(-8).join(''));
  await signs(d);
  const account = await connects(d);
  assert.equal(await isOffered(), undefined);
  await assert.rejects(removes(), /conflict/);
  assert.equal(keptIn(d).length, 1);
  await takesAway(d, account);
  assert.deepEqual(keptIn(d), []);
});

test('daemon.house_own: a sign-in that was given up leaves the connector, which waits for 7 days from then on', async (t) => {
  const { d } = await asked(t, [says('It is described.')]);
  await signs(d);
  await nights(d, 5);
  const { id } = await app(d.phone).add('house_maker.own_halden', 'personal');
  await takesAway(d, id);
  assert.equal(keptIn(d).length, 1);
  await nights(d, 5);
  assert.equal(keptIn(d).length, 1);
  await nights(d, 3);
  assert.deepEqual(keptIn(d), []);
});

test('daemon.house_own: a removal that is tried again leaves what was signed after it began', async (t) => {
  const x = await connected(t, [describe(HALDEN), says('It is there again.')]);
  const { d, id } = x;
  const { secrets } = d.mac;
  const deletes = secrets.delete.bind(secrets);
  let refused = 0;
  secrets.delete = () => {
    refused += 1;
    throw new Error('the helper is away');
  };
  await d.phone.change('DELETE', `/accounts/${id}`);
  await until('its key could not be deleted', () => refused > 0);
  assert.deepEqual(keptIn(d), []);
  assert.equal(await d.ask(x.thread, 'I have them again.'), 'needs_owner', d.lines.slice(-8).join(''));
  await signs(d);
  secrets.delete = deletes;
  await d.waited(2 * 60_000);
  await until('the account is gone', () => d.rows('SELECT 1 FROM accounts WHERE id = ?', id).length === 0);
  assert.equal(keptIn(d).length, 1);
  assert.deepEqual(await services(d), ['house_maker.own_halden']);
});

const offer = (service: string): Turn =>
  call('tool_call', { op: 'call', name: 'connections', operation: 'offer', args: { service } });
const offersIn = (d: Daemon): unknown[] =>
  d
    .rows(
      "SELECT state, body ->> '$.text' AS text FROM cards WHERE body ->> '$.code' = 'connect_offer' ORDER BY rowid",
    )
    .map((c) => [c['state'], c['text']]);
const HALDEN_OFFER = 'Halden (api.example.com) can be connected to Personal.';

test('daemon.house_own: the owner names their lamps and gets the offer with the host on it, which ends with the connector', async (t) => {
  const { d, thread } = await asked(t, [
    ...[says('It is described.'), offer('Halden'), says('Tap the card.')],
  ]);
  await signs(d);
  assert.equal(await d.ask(thread, 'I have Halden lamps.'), 'succeeded', d.lines.slice(-8).join(''));
  assert.deepEqual(offersIn(d), [['open', HALDEN_OFFER]]);
  await d.phone.change('DELETE', '/accounts/house_maker.own_halden');
  assert.deepEqual([keptIn(d), offersIn(d)], [[], [['superseded', HALDEN_OFFER]]]);
});

test('daemon.house_own: a connector that calls itself like another service is not found by that name', async (t) => {
  const named = (slug: string, name: string): Turn =>
    describe(but({ slug, name, origin: `https://${slug.slice(4)}.example.com` }));
  const { d, thread } = await asked(t, [
    ...[says('Described.'), named('own_g1', 'Google'), says('Described.')],
    ...[named('own_g2', 'G\u043e\u043egle'), says('Described.'), offer('Google'), says('Tap the card.')],
    ...[named('own_twin', 'Halden'), says('Described.'), offer('Halden'), says('Which one?')],
  ]);
  await signs(d);
  const more = async (words: string): Promise<void> => {
    assert.equal(await d.ask(thread, words), 'needs_owner', d.lines.slice(-8).join(''));
    await signs(d);
  };
  const alsoCalled = async (): Promise<Record<string, string[]>> => {
    const { services: all } = await app(d.phone).list();
    const own = all.filter((s) => s.id.startsWith('house_maker.own'));
    return Object.fromEntries(own.map((s) => [s.id.slice('house_maker.'.length), s.aliases]));
  };
  await more('Another maker.');
  await more('And another one.');
  assert.deepEqual(await alsoCalled(), { own_g1: [], own_g2: [], own_halden: ['Halden'] });
  assert.equal(await d.ask(thread, 'Connect Google.'), 'succeeded', d.lines.slice(-8).join(''));
  assert.deepEqual(offersIn(d), [['open', 'Google can be connected to Personal.']]);

  // Of two that have one name neither is found by it.
  await more('One more of Halden.');
  assert.deepEqual(await alsoCalled(), { own_g1: [], own_g2: [], own_halden: [], own_twin: [] });
  assert.equal(await d.ask(thread, 'I have Halden lamps.'), 'succeeded', d.lines.slice(-8).join(''));
  assert.equal(offersIn(d).length, 1);
});

test('daemon.house_own: a file that the owner has put beside the copies stays, and is no connector', async (t) => {
  const { d } = await journey(t);
  const home = d.host.port('homeRepo');
  const [path, text] = ['house/connectors/own_notes.json', '{ "lamps": 3 }\n'];
  await until('the first files are there', () => d.store.readTx((r) => home.view(r)) !== null);
  await home.commit({
    ...{ verb: 'create', files: [{ path, text }], origin: 'owner' },
    actor: { kind: 'owner', deviceId: d.phone.id },
  });
  await nights(d, 1);
  assert.equal(await home.read(path), text);
  assert.ok(d.lines.some((l) => l.includes('house.not_a_copy')));
  assert.deepEqual(await services(d), []);
});

test('daemon.house_own: a copy that could not be written, or not be taken away, is made right in the night', async (t) => {
  const { d } = await asked(t, [says('It is described.')]);
  const home = d.host.port('homeRepo');
  const commitIn = home.commitIn.bind(home);
  let isFull = true;
  home.commitIn = (tx, c) => {
    if (isFull && c.files.some((f) => f.path.startsWith('house/connectors/'))) throw new Error('disk full');
    return commitIn(tx, c);
  };
  await signs(d);
  assert.deepEqual([keptIn(d).length, existsSync(copyIn(d))], [1, false]);
  isFull = false;
  await nights(d, 1);
  await until('its copy is in home/', () => existsSync(copyIn(d)));

  const id = await connects(d);
  isFull = true;
  await takesAway(d, id);
  assert.deepEqual([keptIn(d), existsSync(copyIn(d))], [[], true]);
  isFull = false;
  await nights(d, 1);
  await until('its copy is gone', () => !existsSync(copyIn(d)));
});

test('daemon.house_own: a word that the maker says to the earlier text does not make the new one tried', async (t) => {
  const v2 = JSON.parse(JSON.stringify(HALDEN).replaceAll('/v1/', '/v2/')) as JsonObject;
  const x = await connected(t, [describe(v2), says('It is another one now.')]);
  const { d } = x;
  assert.equal(await d.ask(x.thread, 'They have a newer interface.'), 'needs_owner');
  const held = x.holds('v1');
  const tap = x.tap('on');
  await until('the maker has it', held.isAsked);
  await signs(d);
  held.ends();
  assert.equal(await tap, 'confirmed');
  assert.deepEqual([x.lamp().untried, await x.byBot('off')], [true, 'refused']);
  assert.deepEqual([await x.tap('on'), await x.byBot('off')], ['confirmed', 'confirmed']);
});

test('daemon.house_own: two chats that ask for the same connector get one, and the second yes leaves it tried', async (t) => {
  const again = [describe(HALDEN), says('It is there already.')];
  const { d } = await asked(t, [describe(HALDEN), says('Described.'), says('Described.'), ...again]);
  const thread = await d.thread();
  assert.equal(await d.ask(thread, 'I have Halden lamps.'), 'needs_owner', d.lines.slice(-8).join(''));
  const open = () =>
    d.rows("SELECT run_id, body FROM cards WHERE kind = 'approval' AND state = 'open' ORDER BY rowid");
  const yes = async (): Promise<void> => {
    const [card] = open();
    await d.approve(JSON.parse(String(card?.['body'])) as ApprovalCard);
    assert.equal(await d.settled(String(card?.['run_id']), 'needs_owner'), 'succeeded');
  };
  assert.equal(open().length, 2);
  await yes();
  await connects(d);
  await until('its lamp is in the house', () => now(d).parts.length === 1);
  await saysWhat(d);
  const x = hands(d);
  assert.equal(await x.tap('on'), 'confirmed');
  await yes();
  assert.deepEqual([x.lamp().untried, await x.byBot('off')], [undefined, 'confirmed']);
  // A third asks nobody.
  assert.equal(await d.ask(thread, 'I have Halden lamps.'), 'succeeded', d.lines.slice(-8).join(''));
  assert.match(JSON.stringify(d.server.calls().at(-1)), /this very connector is there already/);
  assert.equal(open().length, 0);
});

test('daemon.house_own: full access asks for this signature too, and a no keeps nothing', async (t) => {
  const { d } = await asked(t, [says('Then not.')], turnOn);
  const { fullAccess } = (await d.phone.call('GET', '/policy')) as { fullAccess: { every: unknown } };
  assert.notEqual(fullAccess.every, null, 'it is on');
  const [card] = d.rows("SELECT run_id, action_id FROM cards WHERE kind = 'approval' AND state = 'open'");
  const [run, action] = [String(card?.['run_id']), String(card?.['action_id'])];
  await d.phone.change('POST', `/actions/${action}/decision`, { decision: 'deny' });
  assert.equal(await d.settled(run, 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
  assert.deepEqual([keptIn(d), await services(d)], [[], []]);

  // Whoever would call it all the same finds a no, and a yes without a signature cannot be written at all.
  const describing = new Describing({
    store: () => d.store,
    redactor: () => assert.fail('nothing is asked'),
    copy: () => assert.fail('no copy of what is not kept'),
    thingAtHome: () => Promise.resolve({ shown: '' }),
    code: () => null,
  });
  const payload = new TextEncoder().encode(textOfOwn(ownDescription(HALDEN)));
  const ctx = { key: action, approved: { target: {}, payload }, clock: d.host.clock };
  const decisions = d.rows('SELECT decision, signature FROM approvals WHERE action_id = ?', action);
  assert.deepEqual(
    decisions.map((a) => a['decision']),
    ['deny'],
  );
  await assert.rejects(describing.keep(ctx as unknown as ToolContext), EffectNotApplied);
  assert.throws(
    () =>
      d.store.tx((x) =>
        x
          .prepare("UPDATE approvals SET decision = 'once', signature = NULL WHERE action_id = ?")
          .run([action]),
      ),
    /CHECK/,
  );
  assert.deepEqual(keptIn(d), []);
});

test('daemon.house_own: what was signed before a new start is there after it, and nothing else has changed', async (t) => {
  const { d, asProcess } = await asked(t, [says('It is described.')]);
  await signs(d);
  const program = await asProcess();
  assert.deepEqual(await services(d), ['house_maker.own_halden']);
  await connects(d);
  const lamp = async () => (await view(d)).parts[0];
  while ((await lamp()) === undefined) await d.phone.sync();
  const part = await lamp();
  assert.deepEqual([part?.name, part?.untried], ['Hall lamp', true]);
  await d.phone.change('PATCH', `/house/parts/${part?.id ?? ''}`, { runs: 'a lamp' });
  const tap = { part: part?.id ?? '', ability: 'power', value: 'on', tTap: Date.now() };
  const said = await act<{ outcomes: { result: string }[] }>(d, tap);
  assert.equal(said.outcomes[0]?.result, 'confirmed');
  assert.equal((await lamp())?.untried, undefined);
  program.child.kill('SIGTERM');
  await program.ended;
});
