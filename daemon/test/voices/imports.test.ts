import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { isHeldOut } from '../../src/voices/samples.ts';
import { rest } from '../support/engine-start.ts';
import { type VoicesTest, voicesStart } from '../support/voices-start.ts';

const letters = (n: number): string =>
  [n % 26, Math.floor(n / 26) % 26].map((i) => String.fromCharCode(97 + i)).join('');
/** Invented messages that have next to nothing in common. */
const line = (n: number): string =>
  `I can't take the ${['lamp', 'door', 'road', 'boat', 'hill', 'wall'].map((w) => w + letters(n)).join(' ')} today.`;
const free = (n: number): string[] =>
  Array.from({ length: 200 }, (_, i) => `conv-${i}`)
    .filter((c) => !isHeldOut(c))
    .slice(0, n);
const samples = (n: number, from = 0) =>
  free(n + from)
    .slice(from)
    .map((conversation, i) => ({
      conversation,
      text: line(i + from),
      at: 1_700_000_000_000 + i,
      reply: false,
    }));

let sent = 0;
async function load(x: VoicesTest, kind: string, input: JsonObject): Promise<JsonObject> {
  const { importId } = (await x.route('POST /imports', {}, { clientOpId: `i${++sent}`, kind, input })) as {
    importId: string;
  };
  for (let i = 0; i < 50; i++) {
    const seen = await x.route('GET /imports/{id}', { id: importId });
    if (seen['state'] !== 'reading') return seen;
    await rest(4);
  }
  throw new Error('the import does not end');
}
const open = (x: VoicesTest, kind: string): { id: string; change: JsonObject; source: JsonObject }[] =>
  x.store.readTx((r) =>
    r
      .prepare("SELECT * FROM proposals WHERE kind = ? AND state = 'open' ORDER BY id")
      .all([kind])
      .map((p) => ({
        ...{ id: String(p['id']), change: JSON.parse(String(p['change'])) as JsonObject },
        source: JSON.parse(String(p['source'])) as JsonObject,
      })),
  );
const answer = (x: VoicesTest, id: string, body: JsonObject): Promise<JsonObject> =>
  x.route('POST /proposals/{id}/resolve', { id }, { clientOpId: `a${++sent}`, ...body });

test('people.first_30: thirty people by how often they are written to, nothing read, and one tap says who each is', async (t) => {
  const x = await voicesStart(t);
  const known = x.person({
    name: 'Ann Lee',
    handles: ['p3@post.example', 'ann@lee.example'],
    confirmed: false,
  });
  x.channel.people.push(
    ...Array.from({ length: 40 }, (_, i) => ({
      handle: `p${i}@post.example`,
      name: i % 2 === 0 ? `Person ${i}` : null,
      count: 400 - i,
    })),
    { handle: 'ann@lee.example', name: 'Ann', count: 300 },
    { handle: 'eva@acorn.example', name: 'Eva', count: 1_000 },
  );
  const asked = x.asked.length;
  const report = await load(x, 'people', { space: 'work' });
  assert.equal(report['state'], 'ready', JSON.stringify(report));
  const offers = open(x, 'audience');
  assert.equal(offers.length, 30);
  assert.deepEqual([x.asked.length, x.writing.length], [asked, 0], 'no model is asked');
  assert.deepEqual([...new Set(x.channel.asked)], ['top']);
  assert.equal(x.count('SELECT count(*) FROM cards'), 0, 'they wait in the list, and nothing asks');
  const eva = offers.find((o) => o.change['handle'] === 'eva@acorn.example');
  assert.deepEqual([eva?.change['audience'], eva?.source['count']], ['colleague', 1_000]);
  const ann = offers.filter((o) => o.change['entity'] === known);
  assert.deepEqual([ann.length, ann[0]?.source['count']], [1, 697]);
  await answer(x, eva?.id ?? '', { accept: true });
  await assert.rejects(answer(x, ann[0]?.id ?? '', { accept: true }));
  await answer(x, ann[0]?.id ?? '', { accept: true, editedText: 'investor' });
  const rows = x.store.readTx((r) =>
    r.prepare('SELECT audience FROM entities WHERE audience_confirmed = 1 ORDER BY audience').all(),
  );
  assert.deepEqual(
    rows.map((r) => r['audience']),
    ['colleague', 'investor'],
  );
  await load(x, 'people', { space: 'work' });
  assert.ok(
    !open(x, 'audience').some((o) => o.change['handle'] === 'eva@acorn.example'),
    'and nobody is asked for twice',
  );
});

test('samples.import: pasted texts and each exported format give the owner words alone', async (t) => {
  const x = await voicesStart(t);
  const at = { space: 'work', channel: 'mail', audience: 'customer' };
  const ids = Array.from({ length: 40 }, (_, i) => `<${i}@acorn.example>`).filter((i) => !isHeldOut(i));
  const mail = (n: number, from: string, body: string): string =>
    `From x@x Mon Oct 05 10:0${n}:00 2026\nFrom: ${from}\nDate: Mon, 05 Oct 2026 10:0${n}:00 +0000\nMessage-ID: ${ids[n] ?? ''}\nContent-Type: text/plain; charset=utf-8\n\n${body}\n`;
  const box = [
    mail(1, 'Sam <sam@acorn.example>', `${line(1)}\n\n-- \nSam Doe\n+1 555 000 1111`),
    mail(2, 'Mira <mira@holt.example>', 'A stranger wrote this Zorvelin line to you.'),
    mail(3, 'sam@acorn.example', `${line(3)}\n\nOn Monday Mira wrote:\n> Zorvelin again`),
    mail(4, 'sam@acorn.example', 'I am out of the office until Monday, this is an automatic reply.'),
  ].join('\n');
  await assert.rejects(async () => {
    const r = await load(x, 'samples', { ...at, text: box });
    if (r['state'] === 'failed') throw new Error(JSON.stringify(r));
  }, /more than one person|from/);
  const boxed = await load(x, 'samples', { ...at, text: box, from: 'sam@acorn.example' });
  assert.equal(boxed['state'], 'ready', JSON.stringify(boxed));
  const texts = (): string[] =>
    open(x, 'exemplar').flatMap((p) => (p.change['items'] as { text: string }[]).map((i) => i.text));
  assert.deepEqual(texts().sort(), [line(1), line(3)].sort());
  assert.equal((boxed['report'] as { left: { automatic: number } }).left.automatic, 1);
  const lines = samples(2, 5)
    .map((s) => JSON.stringify(s))
    .join('\n');
  assert.equal((await load(x, 'samples', { ...at, text: lines }))['state'], 'ready');
  assert.equal(texts().length, 4);
  assert.equal(open(x, 'exemplar').length, 1, 'one row for a voice');
  assert.equal(x.count('SELECT count(*) FROM cards'), 0);
  // A secret in a text is masked, and what was forgotten does not come back.
  const key = ['sk', 'ant', 'api03', 'x'.repeat(80)].join('-');
  await load(x, 'samples', {
    ...at,
    text: JSON.stringify({ text: `The code for the door is ${key} as I said`, conversation: free(1)[0] }),
  });
  assert.ok(!JSON.stringify(open(x, 'exemplar')).includes(key));
});

test('samples.import: one conversation in four is held out, the same ones each time', async (t) => {
  const x = await voicesStart(t);
  const items = Array.from({ length: 80 }, (_, i) => ({
    conversation: `c${i}`,
    text: line(i),
    at: i + 1,
    reply: true,
  }));
  const give = () =>
    x.port('voices').importSamples({ space: 'work', channel: 'slack', audience: 'colleague', items });
  const [a, b] = [give(), give()];
  assert.deepEqual(a.heldOut.sort(), b.heldOut.sort());
  assert.ok(a.heldOut.length >= 10 && a.heldOut.length <= 30, String(a.heldOut.length));
  const held = new Set(items.filter((i) => a.heldOut.includes(i.conversation)).map((i) => i.text));
  const offered = (open(x, 'exemplar')[0]?.change['items'] ?? []) as { text: string }[];
  assert.ok(offered.length === 8 && offered.every((o) => !held.has(o.text)));
});

test('exemplars.by_voice, habits.measured: single texts are dropped, five accepted measure the card, and eight are enough', async (t) => {
  const x = await voicesStart(t);
  const at = { space: 'work', channel: 'slack', audience: 'colleague' };
  const words = [
    "it's done, have a look",
    "can't make it today, sorry",
    "that's fine by me",
    "i'm in, see you there",
    "don't wait, i'll be late",
    'got the keys from the desk',
    "we're on the third floor",
  ];
  const items = words.map((text, i) => ({
    conversation: free(20)[i] ?? '',
    text,
    at: 1_700_000_000_000 + i,
    reply: true,
  }));
  const { proposalId = '', offered } = x.port('voices').importSamples({ ...at, items });
  assert.equal(offered.length, 7);
  await answer(x, proposalId, { accept: true, drop: offered.slice(0, 2) });
  const files = x.store.readTx(
    (r) => x.port('homeRepo').view(r)?.list('owner/voices/work-team/exemplars') ?? [],
  );
  assert.equal(files.length, 5);
  assert.match(x.file(files[0] ?? ''), /source: owner_written/);
  const [rule, ...more] = open(x, 'voice_rule');
  assert.equal(more.length, 0);
  assert.equal((rule?.change['features'] as JsonObject)['capitals'], 'lower');
  assert.equal(x.file('owner/voices/work-team/CARD.md'), '', 'nothing holds before the yes');
  await answer(x, rule?.id ?? '', { accept: true });
  assert.match(x.file('owner/voices/work-team/CARD.md'), /capitals: lower/);
  const next = x.port('voices').importSamples({ ...at, items: samples(9, 20) });
  assert.equal(next.offered.length, 3);
  await answer(x, next.proposalId ?? '', { accept: true });
  assert.deepEqual(x.port('voices').importSamples({ ...at, items: samples(9, 60) }).offered, []);
});

test('samples.import: a text of a model that the owner let pass is never taken for theirs', async (t) => {
  const x = await voicesStart(t);
  x.person({ name: 'Mira', handles: ['mira@holt.example'], audience: 'customer' });
  const text = 'The plan comes tomorrow, and I will send it to you then.';
  x.writes(text);
  await x.draft({
    channel: 'mail',
    brief: 'plan comes tomorrow',
    subject: 'plan',
    recipients: [{ handle: 'mira@holt.example' }],
  });
  const r = x.port('voices').importSamples({
    ...{ space: 'work', channel: 'mail', audience: 'customer' },
    items: [{ text: `Hi Mira,\n\n${text}\n\nThanks`, at: 1, conversation: free(1)[0] ?? '', reply: false }],
  });
  assert.deepEqual([r.offered.length, r.left.same], [0, 1]);
});
