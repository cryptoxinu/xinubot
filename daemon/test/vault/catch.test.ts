import assert from 'node:assert/strict';
import { test } from 'node:test';
import { knownFile } from '../../src/store/file-records.ts';
import { readBlob } from '../../src/tools/stored.ts';
import { until } from '../support/model-lab.ts';
import { finds } from '../support/spellings.ts';
import { factsOf, fakeTool, words } from '../support/tool-start.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';
import { calls, catches, everywhere, items, requests, says } from './catch-lab.ts';

const HOUR = 60 * 60_000;
const VALUE = 'marigoldfield';
const SAID = `i always say ${VALUE} when they call me back`;
test('catch.quote, catch.seen_once: what a model saw goes into the vault and out of all that was made of it', async (t) => {
  const d = await wholeDaemon(t, [
    says(`Good, ${VALUE} it is.`),
    catches(VALUE),
    says('I put it into the vault.'),
    says('Yes.'),
  ]);
  const threadId = await d.thread();
  assert.equal(await d.ask(threadId, SAID), 'succeeded');
  assert.ok(finds(VALUE, await everywhere(d)).length > 0, 'the search finds what is there');
  assert.equal(items(d).length, 0, 'code alone does not know it');
  const before = d.server.calls().length;

  assert.equal(await d.ask(threadId, 'and now play some music'), 'succeeded', d.lines.slice(-5).join(''));
  const [item, ...others] = items(d);
  assert.deepEqual([others.length, item?.['origin']], [0, 'caught']);
  const seen = JSON.parse(String(item?.['seen_by'])) as { provider: string; at: number }[];
  assert.deepEqual(
    seen.map((s) => s.provider),
    ['fake'],
  );
  assert.ok((seen[0]?.at ?? 0) > 0);
  assert.equal(await d.ask(threadId, 'still there?'), 'succeeded');

  // The request that followed the catch and every later one hold it no more, nor does anything on the disk.
  assert.ok(requests(d, before).includes(VALUE), 'the model saw it once');
  assert.ok(!requests(d, before + 1).includes(VALUE), requests(d, before + 1));
  assert.deepEqual(finds(VALUE, await everywhere(d)), []);
  const [said] = d.rows("SELECT blocks FROM messages WHERE role = 'owner' ORDER BY id LIMIT 1");
  assert.match(String(said?.['blocks']), /i always say \[vault: [^\]]+\] when they call me back/);
  const [answer] = d.rows("SELECT blocks FROM messages WHERE role = 'bot' ORDER BY id LIMIT 1");
  assert.match(String(answer?.['blocks']), /Good, \[vault: [^\]]+\] it is\./);
});

test('catch.quote: what the bot repeated loses it as well when the clock was put back before it did', async (t) => {
  const turns = [says(`Good, ${VALUE} it is.`), catches(VALUE), says('I put it into the vault.')];
  let asked = 0;
  const d: WholeDaemon = await wholeDaemon(t, () => {
    // The model has read the message by now, and its answer is written down an hour earlier.
    if (asked === 0) d.setClock(-HOUR);
    return turns[asked++];
  });
  // No request may be older than the daemon.
  d.setClock(3 * HOUR);
  const threadId = await d.thread();
  assert.equal(await d.ask(threadId, SAID), 'succeeded');
  assert.ok(finds(VALUE, await everywhere(d)).length > 0, 'the search finds what is there');
  assert.equal(await d.ask(threadId, 'and now play some music'), 'succeeded', d.lines.slice(-5).join(''));
  assert.equal(items(d).length, 1);
  assert.deepEqual(finds(VALUE, await everywhere(d)), []);
});

test('catch.quote: words that are not there, of another conversation or of somebody else change nothing', async (t) => {
  const other = 'tangerineboat';
  const d = await wholeDaemon(t, [
    says('Fine.'),
    says(`I made one up: ${VALUE}.`),
    catches('marigoldfields'),
    catches(other),
    catches(VALUE),
    catches('and'),
    says('None of it is there.'),
  ]);
  const [first, second] = [await d.thread(), await d.thread()];
  await d.ask(first, `they know me as ${other} there`);
  await d.ask(second, 'make up a word');
  const rows = (): unknown =>
    d.rows('SELECT id, blocks FROM messages WHERE thread_id IN (?, ?) AND created_at < ?', first, second, at);
  const at = Date.now();
  const before = rows();
  assert.equal(await d.ask(second, 'and keep it'), 'succeeded');
  assert.equal(items(d).length, 0);
  assert.deepEqual(rows(), before);
  assert.deepEqual([d.mac.vault.seals, d.script.seen.length], [0, 7]);
  const told = requests(d, 6);
  assert.equal(told.split('stand in no message of the owner').length - 1, 3, told);
  assert.match(told, /this is no secret by itself/);
});

test('catch.purge: a question, an action that the owner allowed and a long result lose it as well', async (t) => {
  const post = fakeTool(
    'post',
    { send: { effect: 'external_effect' } },
    {
      facts: (_, args) =>
        Promise.resolve(
          factsOf({
            target: { to: `the board of ${VALUE}` },
            payload: new TextEncoder().encode(JSON.stringify(args)),
          }),
        ),
    },
  );
  const long = `${'A line of a long list.\n'.repeat(20_000)}${VALUE}\n`;
  const notes = fakeTool('club_list', { read: { does: () => words(long) } });
  const d = await wholeDaemon(
    t,
    [
      calls('ask_owner', { op: 'ask', prompt: `Is it ${VALUE}?`, options: ['Yes', 'No'] }),
      calls('club_list', { op: 'read' }),
      calls('post', { op: 'send', text: `The word is ${VALUE}` }),
      says('It is sent.'),
      catches(VALUE),
      says('I put it into the vault.'),
    ],
    { tools: [post, notes] },
  );
  const threadId = await d.thread();
  const { runId } = await d.phone.send(threadId, SAID);
  assert.equal(await d.settled(runId as string), 'needs_owner');
  await d.phone.answer(String(d.rows("SELECT id FROM cards WHERE kind = 'question'")[0]?.['id']), {
    option: 'Yes',
  });
  await until(
    'it asks',
    () => d.rows("SELECT id FROM cards WHERE kind = 'approval' AND state = 'open'").length > 0,
  );
  assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', d.lines.slice(-5).join(''));
  assert.equal(await d.ask(threadId, 'thanks'), 'succeeded', d.lines.slice(-5).join(''));
  assert.equal(post.ran.length, 1);
  assert.equal(items(d).length, 1);
  assert.deepEqual(finds(VALUE, await everywhere(d)), []);
  const [action] = d.rows('SELECT state FROM actions');
  assert.equal(action?.['state'], 'confirmed', 'what was done stays known');
  assert.deepEqual(d.host.port('auditLog').verify(), { ok: true });

  // The long list without the value is a file of this conversation as before, and nobody knows the old one.
  const files = d.rows(
    'SELECT x.sha256, b.refs FROM file_records x LEFT JOIN blobs b ON b.sha256 = x.sha256',
  );
  assert.deepEqual(
    files.map((x) => x['refs']),
    [1],
  );
  const sha256 = String(files[0]?.['sha256']);
  assert.equal(d.store.readTx((r) => knownFile(r, sha256, threadId))?.origin, 'system');
  const kept = new TextDecoder().decode(await readBlob(d.host.port('blobs'), sha256));
  assert.match(kept, /A line of a long list\.\n\[vault: [^\]]+\]\n$/);
});
