import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, Labels } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { calls } from '../documents/support/talk.ts';
import { sign } from '../support/choice.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import type { Typed } from '../support/fake-sheets.ts';
import { startFixtureWeb } from '../support/fixture-web.ts';
import { connectPart, mayConnect } from '../support/mail-daemon.ts';
import { until } from '../support/model-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { sheetsWorld } from '../support/sheets-daemon.ts';
import { type TrackerDay, trackerDay } from '../trackers/support/day.ts';

const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
const link = calls('tracker', { op: 'link', collection: 'pipeline' });
const EVERY_MS = 2_000;
const SOON_MS = 60_000;
const FILE = 'orchard-pipeline';
const DANA = { role: 'writer', kind: 'user', email: 'Dana@example.com' } as const;
const EVE = { role: 'reader', kind: 'user', email: 'eve@example.com' } as const;
const ROWS: Typed[][] = [
  ['Company', 'Contact', 'Stage', 'Next step'],
  ...Array.from({ length: 6 }, (_, i) => [`Firm ${i + 1}`, `Person ${i + 1}`, 'lead', 'Call']),
];

interface Sheet {
  pendingId: string;
  diff: string;
}
/** The change that waits for a signature on a card in the chat, of which there is one. */
async function waits(d: TrackerDay): Promise<Sheet & { policyVersion: number }> {
  const { pending, policyVersion } = (await d.phone.call('GET', '/policy')) as unknown as {
    pending: Sheet[];
    policyVersion: number;
  };
  const cards = d
    .rows("SELECT body FROM cards WHERE kind = 'proposal' AND state = 'open'")
    .map((c) => (JSON.parse(String(c['body'])) as { proposalId: string }).proposalId);
  const [one, ...more] = pending.filter((p) => cards.includes(p.pendingId));
  assert.deepEqual(more, []);
  return { ...(one ?? assert.fail('nothing waits')), policyVersion };
}
async function signs(d: TrackerDay): Promise<string> {
  const { pendingId, diff, policyVersion } = await waits(d);
  await sign(d, { kind: 'policy', pendingId, diffDigest: sha256Hex(diff), policyVersion });
  return diff;
}

test('daemon.sheet_shared: a sheet that the owner shares is followed once they sign for its people, and for nobody else', async (t) => {
  const web = await startFixtureWeb(t);
  const world = sheetsWorld(web);
  const sheet = world.sheets.add({ id: FILE, name: 'Orchard pipeline' });
  sheet.page('Firms', ROWS);
  sheet.file.others = [DANA];
  let written = Date.now() - 3_600_000;
  const types = (ref: string, value: string): void => {
    sheet.type(ref, value);
    sheet.file.changed = new Date((written += 60_000)).toISOString();
  };
  const fill = calls('tracker', { op: 'fill', collection: 'pipeline', source: { fileId: FILE } });
  const d = await trackerDay(
    t,
    [fill, says('They are in.'), link, says('Please sign.'), link, says('Please sign once more.')],
    { web, rules: mayConnect, asksEveryMs: EVERY_MS },
  );
  for (const part of ['connections', 'cloud-files', 'sheet-links'])
    assert.equal(await d.host.need(part), 'ready', part);
  d.tracker('pipeline');
  await connectPart(d, world.auth, 'google_files', sam, 'personal');
  const thread = await d.thread();
  const state = (): unknown[] =>
    d.rows('SELECT state, why FROM sheet_links').flatMap((l) => [l['state'], l['why']]);
  const valueOf = async (firm: string, field: string): Promise<unknown> =>
    (await d.page('pipeline')).rows.find((r) => r.data['firm'] === firm)?.data[field];
  const rules = (): number =>
    d.rows("SELECT 1 FROM policy_items WHERE key LIKE 'sheet:%' AND state = 'in_force'").length;
  const isIn = (step: string): Promise<void> =>
    until(
      `the step to ${step}`,
      () => d.rows("SELECT 1 FROM records WHERE data ->> '$.next_step' = ?", step).length > 0,
      SOON_MS,
    );

  assert.equal(await d.ask(thread, 'Put my orchard sheet into the pipeline.'), 'succeeded');
  assert.equal(d.told()['written'], 6, JSON.stringify(d.told()));
  assert.equal(await d.ask(thread, 'Keep it in step with the sheet.'), 'succeeded');
  assert.match(
    d.told()['says'] as string,
    /^Pipeline does not follow Orchard pipeline yet.*dana@example\.com/,
  );
  assert.deepEqual([state(), d.notices('sheet_follows'), rules()], [['known', 'shared'], [], 0]);

  // They read the names, the tracker and the sheet, and sign just that.
  const signed = await signs(d);
  assert.match(
    signed,
    /^thing_setting sheet:acc_\w+:[0-9a-f]{64}: not set -> \["dana@example\.com"\] \(loosens\)$/m,
  );
  assert.match(signed, /A tracker may follow a sheet that these people can open too: "dana@example\.com"\./);
  assert.match(signed, /Pipeline may follow the sheet “Orchard pipeline”/);
  assert.deepEqual([state(), rules()], [['on', null], 1]);
  assert.match(d.notice('sheet_follows').text, /marked as from others/);
  await until('the first look', () => d.rows('SELECT 1 FROM sheet_base').length === 6, SOON_MS);

  // What Dana writes comes in as from others. In a field that the owner decides it waits for them.
  types('D3', 'Send the deck');
  types('C3', 'passed');
  await isIn('Send the deck');
  const [change] = d.rows(
    "SELECT origin, labels, device_id, run_id FROM record_history WHERE after ->> '$.next_step' = 'Send the deck'",
  );
  assert.deepEqual(
    [change?.['origin'], change?.['device_id'], change?.['run_id']],
    ['untrusted', null, null],
  );
  const labels = JSON.parse(String(change?.['labels'])) as Labels;
  assert.deepEqual([labels.untrusted, labels.ownFiles ?? false], [true, false]);
  assert.notEqual(await valueOf('Firm 2', 'stage'), 'passed');
  const asks = d.rows("SELECT diff FROM proposals WHERE kind = 'tracker_field' AND state = 'open'");
  assert.ok(
    asks.some((a) => /Firm 2.*: stage[^]*\+ passed/.test(String(a['diff']))),
    JSON.stringify(asks),
  );

  // What the owner has written stays, and is asked about.
  const row = (await d.page('pipeline')).rows.find((r) => r.data['firm'] === 'Firm 4') ?? assert.fail();
  const op = { type: 'upsert', recordId: row.id, rev: row.rev, values: { next_step: 'My own words' } };
  await d.phone.change('POST', '/trackers/personal/pipeline/records', { op: op as unknown as JsonObject });
  types('D5', 'Words of others');
  types('D6', 'Lunch');
  await isIn('Lunch');
  assert.equal(await valueOf('Firm 4', 'next_step'), 'My own words');

  // Somebody whom nobody has signed for is let in: that is the end of it, and nothing they write comes in.
  sheet.file.others = [DANA, EVE];
  types('D7', 'Written by a stranger');
  await until('the end of the following', () => state()[0] === 'held', SOON_MS);
  assert.deepEqual([state(), rules()], [['held', 'shared'], 0]);
  assert.match(d.notice('sheet_held').text, /Somebody whom you have not signed for can open the sheet/);
  assert.equal(await valueOf('Firm 6', 'next_step'), 'Call');

  // Asked anew, the owner signs for both. What was written in between is shown first.
  assert.equal(await d.ask(thread, 'Follow it again, please.'), 'succeeded');
  assert.equal(state()[0], 'held');
  assert.match(await signs(d), /-> \["dana@example\.com","eve@example\.com"\]/);
  await until('the card', () => d.notices('sheet_review').length > 0, SOON_MS);
  assert.match(
    d.notice('sheet_review').text,
    /Firm 6, Person 6: next step from “Call” to “Written by a stranger”/,
  );
  // The people are still there, so it says no word of nobody else.
  assert.match(
    d.notice('sheet_review').text,
    /^Somebody whom you had not signed for could open Orchard pipeline\. If/,
  );
  assert.equal(await valueOf('Firm 6', 'next_step'), 'Call');
  await d.taps(d.notice('sheet_review').id, 'use_now');
  await isIn('Written by a stranger');
  assert.deepEqual([state(), rules()], [['on', null], 1]);
  assert.deepEqual(sheet.batches, [], 'nothing was written into the sheet');
});
