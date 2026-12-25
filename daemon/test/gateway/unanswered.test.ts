import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { ownerZone } from '../../src/engine/zone.ts';
import type { ScriptedDevice } from '../support/scripted-client.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { until } from '../support/model-lab.ts';
import {
  POSTS,
  SAY_FIRST,
  askFor,
  itIsMine,
  letIn,
  notMe,
  posting,
  raises,
  right,
  says,
  setting,
  signs,
  told,
  withStranger,
} from '../support/strangers.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';

const SEND = '*/*/post.send';
const everything = right('primary.mode', 'run_everything');
const actionOf = (d: WholeDaemon, runId: string): string =>
  String(d.rows('SELECT id FROM actions WHERE run_id = ? ORDER BY created_at DESC', runId)[0]?.['id']);
/** The bot posts once for each thing that it is told, and says so. */
const postsOnce = (seen: Seen): Turn => (seen.blocks.at(-1)?.type === 'text' ? POSTS : says('It is done.'));
const start = async (by: ScriptedDevice, threadId: string): Promise<string> =>
  (await by.send(threadId, 'Tell the board.'))['runId'] as string;

test('unanswered.yes: a yes of a device that the owner is asked about lets nothing out, and its no still counts', async (t) => {
  const post = posting();
  const { d, mac, threadId } = await withStranger(t, postsOnce, { tools: [post] });

  // Neither to its own work nor to that of the owner.
  const own = await start(mac, threadId);
  assert.equal(await d.settled(own), 'needs_owner');
  await assert.rejects(d.approve(undefined, mac), SAY_FIRST);
  await mac.change('POST', `/actions/${actionOf(d, own)}/decision`, { decision: 'deny' });
  d.host.port('engine').cancel(own, 'owner');

  const run = await start(d.phone, await d.thread());
  assert.equal(await d.settled(run), 'needs_owner');
  await assert.rejects(d.approve(undefined, mac), SAY_FIRST);
  assert.deepEqual(
    [d.rows('SELECT state FROM actions WHERE run_id = ?', run)[0]?.['state'], post.ran.length],
    ['proposed', 0],
  );
  await d.approve();
  assert.equal(await d.settled(run, 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
  assert.equal(post.ran.length, 1);
});

test('unanswered.rules: nothing that it signs is a rule, here or at Xinu Host, until the owner says that it is theirs', async (t) => {
  const { d, mac } = await withStranger(t, [], { tools: [posting()] });
  await signs(d, d.phone, setting(SEND, 'block'));
  const before = JSON.stringify(d.rows('SELECT * FROM policy_items ORDER BY id'));
  const kept = JSON.stringify(d.mac.memory.known().rules);
  await assert.rejects(signs(d, mac, setting(SEND, null)), SAY_FIRST);
  await assert.rejects(signs(d, mac, everything), SAY_FIRST);
  await assert.rejects(raises(d, mac, 900_000_000), SAY_FIRST);
  assert.equal(JSON.stringify(d.rows('SELECT * FROM policy_items ORDER BY id')), before);
  // Xinu Host looks for itself, also when this process would pass such a signature on.
  assert.equal(JSON.stringify(d.mac.memory.known().rules), kept);
  assert.equal(d.mac.memory.isAsked(mac.id), true);

  const { pendingId } = await askFor(mac, everything);
  await mac.change('POST', `/policy/pending/${pendingId}/decline`, {});
  await itIsMine(d, mac);
  await until('Xinu Host has heard it', () => !d.mac.memory.isAsked(mac.id));
  await signs(d, mac, everything);
  assert.equal(d.rows("SELECT value FROM policy_items WHERE key = 'primary.mode'").length, 1);
});

test('unanswered.runs: a run that has heard it asks before each effect outside, whatever is allowed without asking', async (t) => {
  const post = posting();
  const { d, mac, threadId } = await withStranger(t, postsOnce, { tools: [post] });
  await signs(d, d.phone, everything);
  const card = (): string =>
    JSON.stringify(d.rows("SELECT body FROM cards WHERE kind = 'approval' AND state = 'open'"));

  const theirs = await start(mac, threadId);
  assert.equal(await d.settled(theirs), 'needs_owner', d.lines.slice(-8).join(''));
  assert.match(card(), /A device that you have not called yours had a word in this chat/);
  d.host.port('engine').cancel(theirs, 'owner');
  // What it said still stands there when the owner goes on.
  const after = await start(d.phone, threadId);
  assert.equal(await d.settled(after), 'needs_owner');
  d.host.port('engine').cancel(after, 'owner');
  assert.equal(post.ran.length, 0);

  // A talk that it had no word in goes on as the owner has it.
  assert.equal(
    await d.settled(await start(d.phone, await d.thread())),
    'succeeded',
    d.lines.slice(-8).join(''),
  );
  assert.equal(post.ran.length, 1);
  await itIsMine(d, mac);
  assert.equal(await d.settled(await start(mac, threadId)), 'succeeded', d.lines.slice(-8).join(''));
  assert.equal(post.ran.length, 2);
});

test('unanswered.answers: a run that it told something on a card asks like one that it wrote to', async (t) => {
  const post = posting();
  const asks = {
    events: [
      { tool_call: { name: 'ask_owner', args: { op: 'ask', prompt: 'Whom?', allowFreeText: true } } },
      { stop: 'tool_calls' as const },
    ],
  };
  const { d, mac } = await withStranger(t, [asks, POSTS], { tools: [post] });
  await signs(d, d.phone, everything);
  const run = await start(d.phone, await d.thread());
  assert.equal(await d.settled(run), 'needs_owner', d.lines.slice(-8).join(''));
  const [card] = d.rows("SELECT id FROM cards WHERE kind = 'question' AND state = 'open'");
  await mac.answer(String(card?.['id']), { text: 'Everybody.' });
  await until('it asks', () => d.rows("SELECT id FROM cards WHERE kind = 'approval'").length === 1);
  assert.equal(post.ran.length, 0, d.lines.slice(-8).join(''));
});

test('unanswered.secrets: it replaces no key, and a new one waits aside until the owner says that it is theirs', async (t) => {
  const { d, mac } = await withStranger(t, []);
  const put = (by: ScriptedDevice, name: string, value: string): Promise<JsonObject> =>
    by.change('POST', `/secrets/${name}`, { value });
  const owners = d.mac.secrets.get('provider.fake');
  await assert.rejects(put(mac, 'provider.fake', 'theirs'), SAY_FIRST);
  assert.equal(d.mac.secrets.get('provider.fake'), owners);
  assert.deepEqual(await put(mac, 'provider.new', 'theirs'), { waits: true });
  assert.equal(d.mac.secrets.get('provider.new'), undefined);
  await itIsMine(d, mac);
  await until('it is there', () => d.mac.secrets.get('provider.new') === 'theirs');

  const next = await letIn(d, d.phone);
  await put(next, 'provider.other', 'theirs');
  await notMe(d, next);
  assert.deepEqual(
    told(d).filter((line) => line.includes('provider.other')),
    ['Thrown away: the key that it gave for provider.other. Nothing has used it.'],
  );
  await until('Xinu Host has heard it', () => d.mac.memory.devices.has(next.id));
  assert.equal(d.mac.memory.aside.size, 0);
  assert.equal(d.mac.secrets.get('provider.other'), undefined);
});

test('unanswered.zone: the time zone of a phone in question is not that of the owner, until it is theirs', async (t) => {
  const { d } = await withStranger(t, []);
  const zone = (): string => d.store.readTx((r) => ownerZone(r));
  const at = async (by: ScriptedDevice, timeZone: string): Promise<void> => {
    await by.connect();
    by.presence('active', timeZone);
  };
  await at(d.phone, 'Europe/Berlin');
  await until('the zone of the phone', () => zone() === 'Europe/Berlin');
  const other = await letIn(d, d.phone, 'phone');
  await at(other, 'Pacific/Kiritimati');
  await until(
    'its zone is noted',
    () => d.rows("SELECT 1 FROM devices WHERE time_zone = 'Pacific/Kiritimati'").length === 1,
  );
  assert.equal(zone(), 'Europe/Berlin');
  await itIsMine(d, other);
  await until('it counts', () => zone() === 'Pacific/Kiritimati');
});
