import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DateRow, HealthComponent, JsonObject, LinkView } from '@xinu/proto';
import type { LinkHost } from '../../src/gateway/ports.ts';
import { DateList } from '../../src/helper/dates.ts';
import { LinkSetting, relayUrl } from '../../src/link/choice.ts';
import { type Paired, paired } from '../support/paired.ts';
import { Refused, type ScriptedDevice, until } from '../support/scripted-client.ts';

const OURS = 'https://relay.example/';
const FREE = 'https://free.example/';
const GB = 1_000_000_000;
type List = Parameters<LinkHost['admit']>[0];
const refusedAs = (code: string) => (e: unknown) => e instanceof Refused && e.code === code;

/** A daemon with a phone, and what it told Xinu Host. */
async function start(t: Parameters<typeof paired>[0]): Promise<Paired & { told: List[] }> {
  const told: List[] = [];
  const host: LinkHost = {
    admit: (list) => {
      told.push(list);
      return Promise.resolve();
    },
    dial: () => Promise.reject(new Error('nobody is dialled here')),
  };
  const p = await paired(t, {
    wire(h) {
      const rows: (() => HealthComponent[])[] = [];
      const dates = new DateList(h.log);
      h.provide('linkHost', host);
      h.provide('dates', dates);
      h.provide('healthParts', {
        also: (r) => void rows.push(r),
        components: () => rows.flatMap((r) => r()),
        dates: () => dates.read().rows,
      });
    },
  });
  return { ...p, told };
}

const link = async (d: ScriptedDevice): Promise<LinkView> =>
  (await d.call('GET', '/link')) as unknown as LinkView;
const enter = async (
  d: ScriptedDevice,
  fields: JsonObject = { url: OURS, billDay: 14 },
): Promise<LinkView> => {
  const authority = d.own({ kind: 'link_relay', ...fields }) as unknown as JsonObject;
  return (await d.change('PUT', '/link/relay', { authority })) as unknown as LinkView;
};
const choose = async (d: ScriptedDevice, choice: LinkView['choice'], rev: number): Promise<LinkView> =>
  (await d.change('PUT', '/link/choice', { choice, rev })) as unknown as LinkView;
const month = (p: Paired): string => new Date(p.g.clock.now()).toISOString().slice(0, 7);
const seen = (p: Paired, s: object = {}): LinkView =>
  p.g.host.port('linkSwitch').seen({ free: FREE, freeOn: true, ownOn: true, ...s });
const events = (p: Paired): LinkView[] =>
  p.g
    .rows("SELECT payload FROM events WHERE type = 'link.changed' ORDER BY seq")
    .map((r) => (JSON.parse(String(r['payload'])) as { link: LinkView }).link);

test('link.switch: without a relay of our own there is the free one alone', async (t) => {
  const p = await start(t);
  assert.deepEqual(await link(p.phone), { choice: 'auto', rev: 0, relays: [], freeOn: false, spent: false });
  seen(p, { ownOn: false });
  assert.deepEqual((await link(p.phone)).relays, [{ kind: 'free', url: FREE }]);
  await assert.rejects(choose(p.phone, 'own', 0), refusedAs('conflict'));
  assert.equal((await choose(p.phone, 'free', 0)).choice, 'free');
});

test('link.switch: the address of a relay needs the approval key, and Xinu Host hears of it', async (t) => {
  const p = await start(t);
  await assert.rejects(p.phone.change('PUT', '/link/relay', {}), refusedAs('needs_approval'));
  const now = await enter(p.phone);
  assert.deepEqual([now.choice, now.rev, now.relays], ['auto', 1, [{ kind: 'own', url: OURS }]]);
  await until(() => p.told.at(-1)?.own?.url === OURS, 'the relay at Xinu Host');
  assert.deepEqual(p.told.at(-1)?.own, { url: OURS, month: month(p), bytes: 0, limit: 20 * GB });
  for (const url of [
    'http://relay.example/',
    'https://relay.example/x',
    'https://a:b@relay.example/',
    'relay',
  ])
    await assert.rejects(enter(p.phone, { url }), refusedAs('invalid_argument'), url);
  assert.equal(relayUrl(' https://Relay.example '), OURS);
  const gone = await enter(p.phone, {});
  assert.deepEqual([gone.relays, gone.ownOn, gone.billDay], [[], undefined, undefined]);
  await until(() => p.told.at(-1)?.own === undefined, 'no relay at Xinu Host');
});

test('link.switch: a choice counts only where this Mac is as well, and the other devices hear of it', async (t) => {
  const p = await start(t);
  await enter(p.phone);
  await assert.rejects(choose(p.phone, 'own', 1), refusedAs('conflict'));
  assert.equal((await link(p.phone)).choice, 'auto', 'nothing was changed');
  seen(p);
  assert.equal((await choose(p.phone, 'own', 1)).rev, 2);
  assert.equal(events(p).at(-1)?.choice, 'own');
  await until(() => p.told.at(-1)?.own?.only === true, 'Xinu Host dials nobody over the free one');
  await assert.rejects(choose(p.phone, 'free', 1), refusedAs('conflict'));
  // At the menu of the Mac it is the same switch.
  assert.equal(p.g.host.port('linkSwitch').choose('auto', 2).choice, 'auto');
  assert.equal((await link(p.phone)).rev, 3);
  await until(
    () => p.told.at(-1)?.own !== undefined && p.told.at(-1)?.own?.only === undefined,
    'and may again',
  );
  // "Our relay only" with a new address would leave everybody without a way until that one works.
  await choose(p.phone, 'own', 3);
  assert.equal((await enter(p.phone, { url: 'https://other.example/' })).choice, 'auto');
});

test('link.switch: a first relay takes over by itself, and a new address leaves "free only" as it is', async (t) => {
  const p = await start(t);
  seen(p, { ownOn: false });
  await choose(p.phone, 'free', 0);
  assert.equal((await enter(p.phone)).choice, 'auto', 'as its page offers it');
  seen(p);
  const { rev } = await link(p.phone);
  await choose(p.phone, 'free', rev);
  assert.equal((await enter(p.phone, { url: 'https://other.example/' })).choice, 'free');
  assert.equal((await enter(p.phone, {})).choice, 'auto', 'nothing is left to choose');
});

test('relay.month: what the relay before said late is not counted for the new one', async (t) => {
  const p = await start(t);
  await enter(p.phone);
  const word = { own: OURS, month: { month: month(p), bytes: 5 * GB, limit: 40 * GB } };
  assert.equal(seen(p, word).spend?.bytes, 5 * GB);
  const other = 'https://other.example/';
  await enter(p.phone, { url: other });
  const late = seen(p, word);
  assert.deepEqual([late.ownOn, late.spend?.bytes], [false, 0]);
  const now = seen(p, { ...word, own: other });
  assert.deepEqual([now.ownOn, now.spend?.bytes], [true, 5 * GB]);
});

test('link.switch: what stays the same is told once', async (t) => {
  const p = await start(t);
  await enter(p.phone);
  seen(p);
  const before = events(p).length;
  seen(p, { month: { month: month(p), bytes: 5000, limit: 40 * GB } });
  seen(p, { month: { month: month(p), bytes: 900_000_000, limit: 40 * GB } });
  assert.equal(events(p).length, before, 'only the figures moved');
  assert.equal((await link(p.phone)).spend?.bytes, 900_000_000);
  seen(p, { ownOn: false });
  assert.equal(events(p).length, before + 1);
});

test('link.switch: a change that was rolled back is told when it is made again', async (t) => {
  const p = await start(t);
  const setting = new LinkSetting(
    () => p.g.host,
    () => undefined,
  );
  setting.seen({ free: FREE, freeOn: true, ownOn: false });
  const before = events(p).length;
  assert.throws(
    () =>
      p.g.host.store.tx((tx) => {
        setting.choose(tx, 'free', 0);
        throw new Error('the disk is full');
      }),
    /the disk is full/,
  );
  assert.equal(events(p).length, before);
  p.g.host.store.tx((tx) => setting.choose(tx, 'free', 0));
  assert.deepEqual(
    events(p)
      .slice(before)
      .map((v) => v.choice),
    ['free'],
  );
});

test('relay.limit: a tap adds no more than the relay has, and another bill day is no new notice', async (t) => {
  const p = await start(t);
  await p.phone.change('POST', '/threads', { bot: 'primary', space: 'personal' });
  await enter(p.phone);
  const at = (limit: number): LinkView => seen(p, { month: { month: month(p), bytes: 20 * GB, limit } });
  const notices = (): number =>
    p.g
      .rows("SELECT body FROM cards WHERE kind = 'notice'")
      .filter((r) => String(r['body']).includes('relay_spent')).length;
  assert.equal(at(25 * GB).spent, true);
  assert.equal(notices(), 1);
  const { rev } = await enter(p.phone, { url: OURS, billDay: 20 });
  assert.equal(notices(), 1);

  const more = { month: month(p), rev };
  const now = (await p.phone.change('POST', '/link/more', more)) as unknown as LinkView;
  assert.equal(now.spend?.limit, 25 * GB);
  assert.equal(at(60 * GB).spend?.limit, 25 * GB, 'the other 5 GB were not asked for');
});

test('relay.limit: at 20 GB the way over our relay ends, the owner hears it once, and a tap adds 10 GB', async (t) => {
  const p = await start(t);
  // A notice needs a thread to stand in.
  await p.phone.change('POST', '/threads', { bot: 'primary', space: 'personal' });
  await enter(p.phone);
  const at = (bytes: number, limit = 40 * GB): LinkView =>
    seen(p, { month: { month: month(p), bytes, limit } });
  const notices = (): string[] =>
    p.g
      .rows("SELECT body FROM cards WHERE kind = 'notice'")
      .map((r) => JSON.parse(String(r['body'])) as { code: string; text: string })
      .filter((b) => b.code === 'relay_spent')
      .map((b) => b.text);
  assert.equal(at(19 * GB).spent, false);
  assert.deepEqual(notices(), []);
  assert.equal(at(20 * GB).spent, true);
  at(20 * GB + 5000);
  assert.equal(notices().length, 1);
  assert.match(notices()[0] ?? '', /iroh's free relay/);
  assert.equal(p.told.at(-1)?.own?.limit, 20 * GB);

  // One that was restarted knows nothing of before. The larger figure counts, and goes back to it.
  assert.equal(at(10).spend?.bytes, 20 * GB);
  await until(() => p.told.at(-1)?.own?.bytes === 20 * GB, 'the figure for the relay');

  const { rev } = await link(p.phone);
  // Where nothing else may carry them, 1 GB more passes, so that the owner can be asked.
  await choose(p.phone, 'own', rev);
  await until(() => p.told.at(-1)?.own?.limit === 21 * GB, 'the room for the question');
  const more = { month: month(p), rev: rev + 1 };
  await assert.rejects(
    p.phone.change('POST', '/link/more', { ...more, month: '2020-01' }),
    refusedAs('conflict'),
  );
  const now = (await p.phone.change('POST', '/link/more', more)) as unknown as LinkView;
  assert.deepEqual([now.spent, now.spend?.limit, now.spend?.moreCents], [false, 30 * GB, 50]);
  const last = (await p.phone.change('POST', '/link/more', { ...more, rev: rev + 2 })) as unknown as LinkView;
  assert.deepEqual([last.spend?.limit, last.spend?.moreCents], [40 * GB, 0]);
  await assert.rejects(
    p.phone.change('POST', '/link/more', { ...more, rev: rev + 3 }),
    refusedAs('conflict'),
    'the relay itself ends there',
  );

  // It lasts over a restart, and the next month begins at nothing.
  await p.g.restart();
  assert.deepEqual((await link(p.phone)).spend?.limit, 40 * GB);
  await p.g.clock.advance(32 * 86_400_000);
  const fresh = (await link(p.phone)).spend;
  assert.deepEqual([fresh?.bytes, fresh?.limit], [0, 20 * GB]);
});

test('relay.health: our relay has its row once Xinu Host has said how it stands, and its bill a date', async (t) => {
  const p = await start(t);
  const health = async () =>
    (await p.phone.call('GET', '/health')) as unknown as { components: HealthComponent[]; dates: DateRow[] };
  const row = async () => (await health()).components.find((c) => c.component === 'relay');
  await enter(p.phone);
  assert.equal(await row(), undefined);
  seen(p);
  assert.deepEqual(await row(), { component: 'relay', title: 'Our relay', state: 'ok' });
  seen(p, { ownOn: false, ownRefused: true });
  assert.equal((await row())?.state, 'failed');
  assert.match((await row())?.detail ?? '', /HOST_KEYS/);
  assert.equal(seen(p, { ownOn: false, ownRefused: true, clockOff: true }).clockOff, true);
  assert.match((await row())?.detail ?? '', /clock/);
  const [bill] = (await health()).dates;
  assert.deepEqual([bill?.kind, new Date(bill?.at ?? 0).getUTCDate()], ['relay_bill', 14]);
  assert.match(bill?.action ?? '', /free relay/);
  seen(p, { ownOn: false });
  assert.match((await row())?.detail ?? '', /other ways/);
  // Where nothing else may carry them, nobody is told that something does.
  const { rev } = seen(p);
  await choose(p.phone, 'own', rev);
  seen(p, { ownOn: false });
  assert.equal(
    (await row())?.detail,
    'It does not answer. Without a direct way your devices are not connected.',
  );
  assert.doesNotMatch((await health()).dates[0]?.action ?? '', /free relay/);
});
