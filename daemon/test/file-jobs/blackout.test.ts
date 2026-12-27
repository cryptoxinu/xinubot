import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { Json, JsonObject, RedactReviewCard } from '@xinu/proto';
import { openPdf } from '../../src/documents/pdf/read.ts';
import { census } from '../../src/file-jobs/checks/census.ts';
import { calls, pathIn, seen, then } from '../documents/support/talk.ts';
import { textOf } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';
import { Desk } from './support/desk.ts';
import { textPdf } from './support/pdfs.ts';
import { says, sent, started } from './support/whole.ts';

const ACCOUNT = '30917 4426 81';
const WORDS = /30917[\s.-]*4426/;
const statement = (): Promise<Buffer> =>
  textPdf([`Statement of account ${ACCOUNT}\nbalance 12 euros`, 'Terms', `Account: 30917-4426-81`]);
/** As a model asks for it, once it has read the file. */
const blacksOut = then((all) =>
  calls('file_job', {
    op: 'start',
    inputs: [{ path: pathIn(all) }],
    options: { kind: 'pdf.redact', targets: [{ text: ACCOUNT }] },
  }),
);
interface Asked {
  id: string;
  state: string;
  labels: string;
  body: RedactReviewCard;
}
const reviewOf = (d: WholeDaemon): Asked => {
  const [card, ...more] = d.rows("SELECT id, state, labels, body FROM cards WHERE kind = 'redact_review'");
  assert.deepEqual(more, [], 'one card for one job');
  assert.ok(card !== undefined, d.lines.slice(-8).join(''));
  const { id, state, labels, body } = card as Record<string, string>;
  return {
    ...{ id: id ?? '', state: state ?? '', labels: labels ?? '' },
    body: JSON.parse(body ?? '') as RedactReviewCard,
  };
};
const files = (d: WholeDaemon): JsonObject[] =>
  d
    .rows("SELECT body FROM cards WHERE kind = 'file'")
    .map((c) => JSON.parse(String(c['body'])) as JsonObject);
const answers = (d: WholeDaemon, answer: Json): Promise<unknown> =>
  d.phone.change('POST', `/cards/${reviewOf(d).id}/answer`, { answer });
async function untilAsked(
  t: TestContext,
  desk: Desk,
  then: string,
  more: { lookMs?: number } = {},
): Promise<[WholeDaemon, string]> {
  const d = await started(t, [blacksOut, says(then)], { desk, ...more });
  const runId = await sent(d, 'Black out the account number.', [await statement()], ['statement.pdf']);
  assert.equal(await d.settled(runId), 'needs_owner', d.lines.slice(-8).join(''));
  return [d, runId];
}
const painted = (desk: Desk): number =>
  desk.of('docs.start').filter((s) => (s.params as { op: string }).op === 'rebuild').length;

test('daemon.blackout: the owner sees each place, adds one, says yes, and gets a file without the number', async (t) => {
  const desk = new Desk();
  const [d, runId] = await untilAsked(t, desk, 'It is blacked out.');
  const first = reviewOf(d);
  assert.deepEqual(
    first.body.places.map((p) => [p.page, p.by]),
    [
      [1, 'text'],
      [3, 'text'],
    ],
  );
  assert.deepEqual([painted(desk), files(d)], [0, []], 'nothing is made before the yes');
  // The pictures and the list are private, and the phone may look at them.
  assert.match(first.labels, /"private":true/);
  for (const { picture } of first.body.pages) {
    const [row] = d.rows('SELECT labels FROM blobs WHERE sha256 = ?', picture);
    assert.match(String(row?.['labels']), /"private":true/);
    assert.equal((await d.phone.raw('GET', `/blobs/${picture}`)).status, 200);
  }

  const area = { left: 0.1, top: 0.5, right: 0.6, bottom: 0.6 };
  await answers(d, { action: 'missing', digest: first.body.digest, page: 2, area });
  const second = reviewOf(d);
  assert.deepEqual([second.state, second.body.places.length], ['open', 3]);
  await assert.rejects(answers(d, { action: 'all', digest: first.body.digest }), /conflict/);
  assert.equal(painted(desk), 0);

  await answers(d, { action: 'all', digest: second.body.digest });
  assert.equal(await d.settled(runId, 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
  d.script.check();
  assert.equal(d.script.seen.length, 2);
  const [card, ...more] = files(d);
  assert.deepEqual(more, []);
  assert.equal(card?.['name'], 'statement blacked out.pdf');
  const bytes = Buffer.concat(await Array.fromAsync(d.host.port('blobs').open(card['blob'] as string)));
  assert.deepEqual(await census(bytes), { pages: 3, pictures: 3, residues: [] });
  const made = await openPdf(bytes);
  for (let i = 0; i < made.count; i++) assert.equal((await made.unit(i)).text.trim(), '');

  // The number stands in no row of the job or of its cards. The model gave it itself, and hears it from nobody again.
  assert.doesNotMatch(JSON.stringify(d.rows('SELECT * FROM file_jobs')), WORDS);
  assert.doesNotMatch(
    JSON.stringify(d.rows("SELECT * FROM cards WHERE kind IN ('file', 'redact_review')")),
    WORDS,
  );
  const jobEvents = d.rows("SELECT payload FROM events WHERE type = 'filejob.changed'");
  assert.doesNotMatch(JSON.stringify(jobEvents), WORDS);
  const [before, after] = d.script.seen.map((s) => textOf(s).split(ACCOUNT).length - 1);
  assert.equal(after, (before ?? 0) + 1, 'its own call and nothing else');
  assert.match(seen(), /can no longer be selected or searched/);
  assert.doesNotMatch(d.lines.join(''), WORDS);
  assert.deepEqual(readdirSync(join(d.root, 'work/file-jobs')), []);
  // Neither the source nor a picture of the review is attached to what the bot says.
  const said = JSON.stringify(d.rows("SELECT blocks FROM messages WHERE role = 'bot'"));
  for (const { picture } of first.body.pages) assert.ok(!said.includes(picture));
});

test('daemon.blackout: the daemon ends while the owner looks, and the next one goes on from the same list', async (t) => {
  const desk = new Desk();
  const [was, runId] = await untilAsked(t, desk, 'never said here');
  const { body } = reviewOf(was);
  await was.stop();
  const d = await started(t, [says('It is blacked out.')], { root: was.root, desk });
  assert.equal(reviewOf(d).state, 'open');
  assert.equal(painted(desk), 0);
  await answers(d, { action: 'all', digest: body.digest });
  assert.equal(await d.settled(runId, 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
  assert.deepEqual([painted(desk), files(d).length], [1, 1]);
  assert.deepEqual(readdirSync(join(d.root, 'work/file-jobs')), []);
});

test('daemon.blackout: the Mac is locked at the yes, the bot has long answered, and the file comes by itself', async (t) => {
  const desk = new Desk();
  const [d, runId] = await untilAsked(t, desk, 'It goes on once the Mac is unlocked.', { lookMs: 50 });
  desk.locked = true;
  await answers(d, { action: 'all', digest: reviewOf(d).body.digest });
  assert.equal(await d.settled(runId, 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
  assert.match(seen(), /goes on by itself as soon as it is unlocked/);
  assert.deepEqual([painted(desk), files(d)], [0, []]);
  desk.locked = false;
  await until('the file is there', () => files(d).length === 1);
  assert.deepEqual([painted(desk), files(d)[0]?.['name']], [1, 'statement blacked out.pdf']);
  const [row] = d.rows('SELECT state FROM file_jobs');
  assert.equal(row?.['state'], 'done');
  assert.equal(d.script.seen.length, 2, 'no model was asked for it');
  await until('its folder is gone', () => readdirSync(join(d.root, 'work/file-jobs')).length === 0);
});
