import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { DraftCard, JsonObject, PrepareAnswer, XLookedAnswer, XTarget } from '@xinu/proto';
import { deriveBundle } from '../../src/backup/recovery-key.ts';
import { registerConnectGuard } from '../../src/connections/registry.ts';
import { meta } from '../../src/engine/rows.ts';
import { keysUnder } from '../../src/engine/send-keys.ts';
import { DUPLICATE_WINDOW_MS, earlierCopies } from '../../src/policy/duplicates.ts';
import { endDrafts } from '../../src/voices/restored.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import { textOf } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import { newMac } from '../support/new-mac.ts';
import { tempRoot } from '../support/temp-store.ts';
import { rested, resume } from '../support/used-daemon.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';
import { X_CLIENT, says, signInX } from '../support/x-daemon.ts';
import {
  UNDO_MS,
  drafts,
  isPosting,
  postings,
  refused,
  settle,
  sign,
  standing,
  xDesk,
} from '../support/x-desk.ts';

const FIRST = 'The gates open at noon.';
const SECOND = 'Bring a picnic.';
const SERIES = [FIRST, SECOND].join('\n\n---\n\n');
const OTHER = 'The gates close at six.';

function copies(
  d: WholeDaemon,
  account: string,
  text: string,
  now = Date.now(),
  intentId = 'another-request',
) {
  return d.store.readTx((r) => {
    const send: XTarget = { channel: 'x', account, attachments: [] };
    const keys = keysUnder(meta(r, 'digest_key') ?? '', send, text);
    const id = { send, ...keys, bare: keys.textDigest, actionId: null, intentId };
    return earlierCopies(r, id, now);
  });
}

test('x.restored_series: another restore keeps the whole draft and each post once', async (t) => {
  const x = await xDesk(t);
  const { d, account } = x;
  const s = await x.draft(SERIES);
  d.store.tx(endDrafts);
  d.store.tx(endDrafts);
  assert.deepEqual(copies(d, account, OTHER), []);
  const [draft] = d.rows('SELECT intent_id FROM drafts WHERE id = ?', s.draftId);
  const order = String(draft?.['intent_id']);
  assert.deepEqual(copies(d, account, OTHER, Date.now(), order), [], 'another post of the same order');
  assert.deepEqual(copies(d, 'another-account', SECOND), []);
  assert.deepEqual(
    copies(d, account, SERIES).map((c) => c.id),
    [s.draftId],
  );
  for (const text of [FIRST, 'BRING   a picnic.']) {
    assert.deepEqual(
      copies(d, account, text).map((c) => c.rule),
      ['dup.unresolved'],
      'each restored post must warn before the owner reports it',
    );
  }
  const [row] = d.rows("SELECT context -> 'was' AS was FROM drafts WHERE id = ?", s.draftId);
  assert.doesNotMatch(String(row?.['was']), /gates|picnic/i);
});

async function restoreSeries(t: TestContext, when: 'open' | 'sending') {
  const disk = join(dirname(tempRoot(t)), 'disk');
  mkdirSync(disk);
  const key = await deriveBundle(randomBytes(32));
  const x = await xDesk(t, { backup: { root: disk, key: JSON.stringify(key) } });
  const { account } = x;
  const s = await x.draft(SERIES);
  assert.equal(s.actionId, undefined);
  const backup = async (): Promise<string> => {
    await x.d.mac.call('daemon.backup_configure', { label: 'Disk', fingerprint: key.fingerprint });
    const [set = ''] = (await rested(x.d)).sets.map((one) => one.name);
    await x.d.host.port('backupService').idle();
    return set;
  };
  let set: string;
  if (when === 'open') {
    set = await backup();
    await x.tap(s);
  } else {
    const answer = Promise.withResolvers<void>();
    x.x.before = (r) => (isPosting(r) ? answer.promise : Promise.resolve());
    try {
      const p = await x.tap(s);
      await x.d.waited(UNDO_MS);
      await until('the first post is on its way', () => postings(x.x) === 1);
      assert.equal(x.stateOf(p.actionId), 'dispatched');
      set = await backup();
    } finally {
      answer.resolve();
    }
  }
  await x.out();
  assert.deepEqual(standing(x), [FIRST, SECOND]);
  await x.d.host.port('backupService').idle();
  await x.d.stop();

  const mac = newMac(t, { disk, key, set });
  const request = (text: string): string => `Write this for X. ${text}`;
  const d = await wholeDaemon(
    t,
    (seen) => {
      const words = textOf(seen);
      const brief = /^BRIEF .*$/m.exec(words)?.[0];
      const text = [SECOND, OTHER].find((one) => brief?.includes(one) === true);
      if (text !== undefined) return says(JSON.stringify({ text, missing: [] }));
      const asked = [SECOND, OTHER].find((one) => words.includes(request(one)));
      if (asked === undefined || seen.blocks.at(-1)?.type === 'tool_result') return says('Done.');
      return drafts(account, asked);
    },
    {
      web: x.web,
      rules: () => registerConnectGuard('test', () => null),
      backup: { root: mac.backup.root, key: mac.secrets['backup.key'] ?? '' },
      again: { root: mac.root, secrets: mac.secrets },
      secrets: { [`connector.${account}`]: JSON.stringify({ registration: { client_id: X_CLIENT } }) },
    },
  );
  const { phone } = d;
  phone.sign = x.d.phone.sign;
  await phone.pair(d.host.port('pairing').begin().qr, {
    rePair: { deviceId: x.d.phone.id, epoch: x.d.phone.epoch },
  });
  await phone.call('POST', '/sync/ledger', { entries: [] });
  await until('the ledger', () => !d.host.port('ledgerPort').pending(phone.id));
  await phone.snapshot();
  await resume(phone);
  d.signIn();
  for (const name of ['x', 'outbound']) assert.equal(await d.host.need(name), 'ready');
  await signInX(d, x, sam, account, { use: 'read_write' });
  const path = `/accounts/${account}/x-looked`;
  const seen = (await phone.change('POST', path, {})) as unknown as XLookedAnswer;
  const { reviewId } = seen;
  assert.ok(reviewId);
  assert.deepEqual(
    seen.drafts.map((one) => one.draftId),
    [s.draftId],
  );
  const rev = seen.drafts[0]?.rev;
  assert.ok(rev !== undefined);
  assert.equal(seen.drafts[0]?.text, SERIES);
  const members = () =>
    d.rows(
      'SELECT a.id, a.state FROM send_series s JOIN actions a ON a.id = s.action_id WHERE s.draft_id = ? ORDER BY s.n',
      s.draftId,
    );
  if (when === 'sending') {
    assert.deepEqual(
      members().map((m) => m['state']),
      ['unconfirmed', 'expired'],
    );
  }
  const review = async (posted: boolean): Promise<void> => {
    const right = {
      epoch: seen.epoch,
      reviewId,
      there: posted ? [s.draftId] : [],
      revs: posted ? [rev] : [],
    };
    const said = (await phone.change('POST', path, { right })) as unknown as XLookedAnswer;
    assert.equal(said.looked, true);
  };

  const prepare = async (text: string): Promise<PrepareAnswer> => {
    const thread = await d.thread();
    await d.ask(thread, request(text));
    const [row] = d.rows("SELECT body FROM cards WHERE kind = 'draft' AND thread_id = ?", thread);
    if (row === undefined) {
      const runs = d.rows('SELECT state, state_reason, needs FROM runs WHERE thread_id = ?', thread);
      const steps = d.rows(
        'SELECT kind, tool, status FROM steps WHERE run_id IN (SELECT id FROM runs WHERE thread_id = ?)',
        thread,
      );
      const requests = d.script.seen.map((seen) => ({
        blocks: seen.blocks.map((b) => b.type),
        asked: textOf(seen).includes(request(text)),
        writing: /^BRIEF /m.test(textOf(seen)),
      }));
      assert.fail(JSON.stringify({ runs, steps, requests }));
    }
    const card = JSON.parse(String(row['body'])) as DraftCard;
    assert.equal(card.text, text);
    const ids = d.rows('SELECT DISTINCT intent_id FROM drafts WHERE id IN (?, ?)', s.draftId, card.draftId);
    assert.equal(ids.length, 2);
    const body = { rev: card.rev, text, target: card.target as unknown as JsonObject };
    return (await phone.change('POST', `/drafts/${card.draftId}/prepare`, body)) as unknown as PrepareAnswer;
  };
  return { d, x, account, s, members, review, prepare };
}

async function reportedSeries(t: TestContext, when: 'open' | 'sending'): Promise<void> {
  const { d, x, account, s, members, review, prepare } = await restoreSeries(t, when);
  await review(true);
  assert.equal(d.rows('SELECT state FROM drafts WHERE id = ?', s.draftId)[0]?.['state'], 'sent');
  const remaining = d.rows("SELECT id FROM drafts WHERE account_id = ? AND state = 'open'", account);
  const again = await prepare(SECOND);
  assert.deepEqual(
    again.earlier.map((one) => one.state),
    ['reported'],
    'a separate draft of post two must name the earlier report',
  );
  assert.equal(again.floor, true);
  await refused(sign(d, { ...again, earlier: [] }), 'approval_mismatch');
  const [sent] = d.rows(
    'SELECT body FROM cards WHERE id = (SELECT card_id FROM drafts WHERE id = ?)',
    s.draftId,
  );
  const card = JSON.parse(String(sent?.['body'])) as DraftCard;
  assert.deepEqual(
    card.x?.posts.map((p) => [p.text, p.state]),
    [
      [FIRST, 'stands'],
      [SECOND, 'stands'],
    ],
  );
  if (when === 'sending') {
    assert.deepEqual(
      members().map((m) => m['state']),
      ['confirmed', 'expired'],
    );
    assert.deepEqual(remaining, []);
    assert.equal(d.rows("SELECT ref FROM x_holds WHERE state <> 'ended'").length, 0);
  }
  assert.deepEqual((await prepare(OTHER)).earlier, []);
  assert.deepEqual(copies(d, 'another-account', SECOND), []);
  for (const text of [SERIES, FIRST, SECOND]) {
    assert.deepEqual(
      copies(d, account, text).map((c) => c.rule),
      ['dup.recent'],
    );
    const later = Date.now() + DUPLICATE_WINDOW_MS + 60_000;
    assert.deepEqual(
      copies(d, account, text, later).map((c) => c.rule),
      ['dup.unresolved'],
    );
  }
  assert.equal(postings(x.x), 2);
  await d.stop();
}

test('x.restored_series: after a backup, publication and restore, a new request for post two needs a signed warning', async (t) => {
  await reportedSeries(t, 'open');
});

test('x.restored_series: reporting the whole series after a backup during dispatch covers post two', async (t) => {
  await reportedSeries(t, 'sending');
});

test('x.restored_series: resolving only the first action leaves post two in doubt after a backup during dispatch', async (t) => {
  const { d, x, account, members, review, prepare } = await restoreSeries(t, 'sending');
  await review(false);
  await settle(d, String(members()[0]?.['id']), 'confirmed');
  const rest = d.rows("SELECT id FROM drafts WHERE account_id = ? AND state = 'open'", account);
  assert.equal(rest.length, 1);
  const again = await prepare(SECOND);
  assert.deepEqual(
    again.earlier.map((one) => one.state),
    ['expired'],
    'post two must retain its restore warning without a report',
  );
  assert.deepEqual(
    copies(d, account, SECOND).map((c) => c.rule),
    ['dup.unresolved'],
  );
  assert.equal(d.rows('SELECT id FROM handoffs').length, 0);
  assert.equal(postings(x.x), 2);
  await d.stop();
});
