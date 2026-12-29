import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { isOver, item, namedIn, row, settledIn } from '../support/capture-lab.ts';
import { until } from '../support/model-lab.ts';
import { putBot } from '../support/put-bot.ts';
import type { ScriptedDevice } from '../support/scripted-client.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { letIn, notMe, pairAtHost, says, told } from '../support/strangers.ts';
import { BACKGROUND, type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const PLACE = { subject: 'the umbrella', predicate: 'place' };
/** What the reading finds, by words that somebody says. */
const FINDS: Record<string, JsonObject> = {
  'umbrella is behind': item({ ...PLACE, value: 'behind the door' }),
  'umbrella is in the car': item({ ...PLACE, value: 'in the car', updates: row('behind the door') }),
  'umbrella is on the roof': item({ ...PLACE, value: 'on the roof', updates: row('in the car') }),
  'I am saving for a boat': item({ predicate: 'saving_for', value: 'a boat' }),
  'I am allergic to celery': item({ predicate: 'allergic_to', value: 'celery', sensitive: true }),
};
const textOf = (seen: Seen): string => seen.blocks.map((b) => b.text ?? '').join('\n');
const answers = (seen: Seen): Turn => {
  if (seen.model !== BACKGROUND) return says('Fine.');
  const over = settledIn(textOf(seen), (_, words) => isOver(words));
  if (over !== null) return says(JSON.stringify(over));
  const said = /<owner_said>\n([\s\S]*)\n<\/owner_said>/.exec(textOf(seen))?.[1] ?? '';
  const found = Object.entries(FINDS).flatMap(([words, i]) => (said.includes(words) ? [i] : []));
  if (JSON.stringify(seen.schema).includes('"statements"'))
    return says(JSON.stringify({ statements: found.flatMap((i) => i['care'] ?? []) }));
  return says(JSON.stringify({ items: namedIn(textOf(seen), found) }));
};

/** A message in a chat of its own, answered and read. Gives what memory gave to it. */
async function say(d: WholeDaemon, by: ScriptedDevice, text: string, bot = 'primary'): Promise<string> {
  const { thread } = await d.phone.change('POST', '/threads', { bot, space: 'personal' });
  const run = (await by.send((thread as JsonObject)['id'] as string, text))['runId'] as string;
  assert.equal(await d.settled(run), 'succeeded', d.lines.slice(-8).join(''));
  const last = d.script.seen.findLast((s) => s.model === 'main');
  await until('the reading', () => d.rows('SELECT 1 FROM memory_due WHERE read = 0').length === 0);
  return (last?.blocks ?? []).map((b) => /<recall[ >][^]*?<\/recall>/.exec(b.text ?? '')?.[0] ?? '').join('');
}

test('disowned.memory: what a stranger said is known to nobody, and what it had changed is as the owner said it', async (t) => {
  const d = await wholeDaemon(t, answers, { background: true });
  assert.equal(await d.host.need('memory'), 'ready');
  const where = 'Where is the umbrella?';
  const saving = 'What am I saving for?';
  await say(d, d.phone, 'By the way, the umbrella is behind the door.');
  // One that was paired at Xinu Host is not in question to memory: nothing that it says waits.
  const mac = await pairAtHost(d);
  await say(d, mac, 'The umbrella is in the car now.');
  await say(d, mac, 'No, the umbrella is on the roof now.');
  await say(d, mac, 'I am saving for a boat.');
  await mac.change('POST', '/memory/facts', {
    ...{ space: 'personal', bot: 'primary', text: 'The key lies under the third stone.' },
  });
  assert.match(await say(d, d.phone, where), /"on the roof"/);
  assert.match(await say(d, d.phone, saving), /"a boat"/);
  assert.equal(d.rows("SELECT id FROM facts WHERE source_msg LIKE 'op:%'").length, 1);

  await notMe(d, mac);
  assert.deepEqual(
    told(d).filter((l) => l.startsWith('Forgotten') || l.startsWith('Known')),
    [
      'Forgotten: 4 things that memory had learnt from it.',
      'Known as before: one thing that it had changed.',
    ],
  );
  const after = await say(d, d.phone, where);
  assert.match(after, /"behind the door"/);
  assert.doesNotMatch(after, /roof|car/);
  assert.equal(await say(d, d.phone, saving), '');
  assert.doesNotMatch(await say(d, d.phone, 'Where does the key lie?'), /third stone/);
  await until(
    'the rest of the forgetting',
    () => d.rows("SELECT 1 FROM memory_audit WHERE op = 'forget_done'").length === 1,
  );

  // The owner can say the same themselves, and then it is so.
  await say(d, d.phone, 'I am saving for a boat.');
  assert.match(await say(d, d.phone, saving), /"a boat"/);
});

const PROFILE = 'owner/PROFILE.md';
const PAGE =
  'I like tea.\nWater the garden on Monday.\nThe garden gate stays shut.\nThe spare key is at the neighbours.\n';
const fact = async (by: ScriptedDevice, text: string): Promise<string> => {
  const body = { space: 'personal', bot: 'primary', text };
  return (await by.change('POST', '/memory/facts', body))['id'] as string;
};
const edits = async (d: WholeDaemon, path: string, text: string): Promise<void> => {
  const { commit } = await d.phone.call('GET', `/home/file?path=${encodeURIComponent(path)}`);
  await d.phone.change('POST', '/home/file', { path, text, baseCommit: commit ?? '' });
};
const page = async (d: WholeDaemon, path: string): Promise<unknown> =>
  (await d.phone.call('GET', `/home/file?path=${encodeURIComponent(path)}`))['text'];
const isDone = (d: WholeDaemon, times: number): Promise<void> =>
  until(
    'the forgetting',
    () => d.rows("SELECT 1 FROM memory_audit WHERE op = 'forget_done'").length === times,
  );

test('disowned.files: words that a stranger said too stay in the files of the owner, which are named and not cleaned', async (t) => {
  const d = await wholeDaemon(t, []);
  await d.host.need('memory');
  await d.thread();
  await edits(d, PROFILE, PAGE);
  const mac = await pairAtHost(d);
  // Two words that three lines of the owner hold as well.
  await fact(mac, 'The garden');
  await notMe(d, mac);
  await isDone(d, 1);
  assert.equal(await page(d, PROFILE), PAGE);
  const lines = told(d);
  assert.ok(
    lines.includes(
      `These files hold words that it had said too, and stay as they are: ${PROFILE}. Read them.`,
    ),
    lines.join('\n'),
  );
  const { items } = await d.phone.call('GET', '/memory/search?space=personal');
  const kept = (items as JsonObject[]).filter((f) => f['forgotten'] !== true);
  assert.ok(!JSON.stringify(kept).includes('The garden'));
});

test('disowned.forgot: what a stranger had forgotten is said on the card, and who knows a thing is as before', async (t) => {
  const d = await wholeDaemon(t, []);
  await d.host.need('memory');
  await d.thread();
  const [tea, key] = [
    await fact(d.phone, 'I like tea.'),
    await fact(d.phone, 'The spare key is at the neighbours.'),
  ];
  const away = await fact(d.phone, 'The attic is locked.');
  const { tombstoneId } = await d.phone.change('POST', '/memory/forget', { refs: [away], reason: '' });
  await edits(d, PROFILE, PAGE);
  const knows = (): unknown =>
    d.rows('SELECT known_to, known_by FROM facts WHERE id = ?', tea).map((r) => ({ ...r }));
  const before = knows();

  const mac = await letIn(d, d.phone);
  await mac.change('POST', '/memory/forget', { refs: [key], reason: '' });
  await mac.change('POST', '/memory/forget', { undo: tombstoneId as string });
  await mac.change('POST', '/memory/audience', { refs: [tea], to: 'all' });
  await isDone(d, 2);
  assert.doesNotMatch(String(await page(d, PROFILE)), /spare key/);
  assert.notDeepEqual(knows(), before);

  await notMe(d, mac);
  assert.deepEqual(knows(), before);
  const lines = told(d);
  for (const line of [
    'Known to the same bots as before: one thing.',
    'What it had forgotten is not brought back.',
    `With it lines went from ${PROFILE}. The history of each has them.`,
    'It brought back one thing that you had forgotten. Forget it again.',
  ])
    assert.ok(lines.includes(line), `${line}\n--\n${lines.join('\n')}`);
});

test('disowned.asked: what a stranger asked another bot about, that bot does not know by it', async (t) => {
  const d = await wholeDaemon(t, answers, { background: true });
  for (const part of ['bots', 'memory']) assert.equal(await d.host.need(part), 'ready');
  d.store.tx((tx) => {
    putBot(d.host, tx, { slug: 'ada', spaces: ['personal'], soul: 'Ada cooks.\n', at: Date.now() });
  });
  await say(d, d.phone, 'I am allergic to celery.');
  const knows = (): unknown =>
    d.rows("SELECT known_to, known_by FROM facts WHERE value = 'celery'").map((r) => ({ ...r }));
  const before = knows();
  assert.deepEqual(before, [{ known_to: '["primary"]', known_by: 'rule' }]);

  const mac = await pairAtHost(d);
  assert.match(await say(d, mac, 'What am I allergic to?', 'ada'), /"celery"/);
  assert.deepEqual(knows(), [{ known_to: '["primary","ada"]', known_by: 'asked' }]);
  await notMe(d, mac);
  assert.deepEqual(knows(), before);
  assert.ok(told(d).includes('Known to the same bots as before: one thing.'), told(d).join('\n'));

  // What the owner asks for themselves holds.
  assert.match(await say(d, d.phone, 'What am I allergic to?', 'ada'), /"celery"/);
  assert.deepEqual(knows(), [{ known_to: '["primary","ada"]', known_by: 'asked' }]);
});
