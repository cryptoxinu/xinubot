import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { DraftCard, JsonObject, PrepareAnswer } from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';
import { dataDir } from '../../src/store/datadir.ts';
import { openDatabase } from '../../src/store/driver-node-sqlite.ts';
import { migrate, shippedMigrations } from '../../src/store/migrate.ts';
import { actsOn, lastEvent } from '../../src/voices/owner-acts.ts';
import type { Draft } from '../../src/voices/types.ts';
import { samAtWork } from '../support/fake-auth/profiles.ts';
import { proofLines } from '../support/fake-mail/index.ts';
import { textOf } from '../support/loop-lab.ts';
import { allowMail, mailDaemon } from '../support/mail-daemon.ts';
import { DANA, UNDO_MS, knowsDana, mayAnswerDana, says } from '../support/mail-desk.ts';
import { until } from '../support/model-lab.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';
import { dictated, unsure, waitForApproval } from '../voices/receipts.ts';

/** Three conversations with one reader. Only the third has permission to send without a tap. */
async function letters(t: TestContext) {
  let account = '';
  let number = 0;
  const x = await mailDaemon(
    t,
    (seen) => {
      if (/^BRIEF /m.test(textOf(seen))) {
        const text =
          number === 3
            ? 'The plan comes tomorrow, and I will send it to you then.'
            : 'The plan comes tomorrow.';
        return says(JSON.stringify({ text, missing: [] }));
      }
      if (seen.tools.length === 0 || seen.blocks.at(-1)?.type === 'tool_result') return says('Done.');
      const args = {
        op: 'draft',
        channel: 'mail',
        brief: 'the plan comes tomorrow',
        intent: number === 3 ? 'send_if_allowed' : 'review',
        recipients: [{ handle: DANA }],
        thread: { channel: 'mail', account, threadId: `t-${number}`, messageId: `m-${number}` },
      };
      return { events: [{ tool_call: { name: 'draft_message', args } }, { stop: 'tool_calls' }] };
    },
    { spaces: ['personal', 'work'] },
  );
  const { d, mails } = x;
  account = (await x.connect('google', samAtWork, 'work')).mail;
  await allowMail(x, 'google', samAtWork, account);
  knowsDana(d);
  await mayAnswerDana(d, account, 't-3');
  const draft = async (n: number, said = 'What is new?') => {
    number = n;
    mails.box(samAtWork).put({
      id: `m-${number}`,
      thread: `t-${number}`,
      at: d.host.clock.now() - 60_000,
      subject: `Plan ${number}`,
      text: 'When does the plan come?',
      headers: proofLines('google', 'firm.example'),
    });
    const { thread } = await d.phone.change('POST', '/threads', { bot: 'primary', space: 'work' });
    const { id } = thread as { id: string };
    const state = await d.ask(id, said);
    const [row] = d.rows("SELECT id, body FROM cards WHERE kind = 'draft' AND thread_id = ?", id);
    assert.ok(row, `${state} ${d.lines.slice(-6).join('')}`);
    const card = JSON.parse(String(row['body'])) as DraftCard;
    if (number === 3) assert.ok(card.grantMaySend, JSON.stringify([card.noGrant, card.flags, card.notes]));
    return { ...card, cardId: String(row['id']) };
  };
  return { d, mails, draft };
}

for (const said of [
  ...dictated,
  'Email Dana the plan.',
  'Ask Dana if she can come on Friday.',
  'Tell Dana where the plan is and let me know.',
])
  test(`daemon.recipient: ${said}`, async (t) => {
    const { d, mails, draft } = await letters(t);
    const card = await draft(3, said);
    const uses = d.rows('SELECT uses FROM grants')[0]?.['uses'];
    const actions = d.rows('SELECT id FROM actions');
    const outcome = [card.state, mails.taken.length, actions.length, uses];
    assert.deepEqual(outcome, ['sent', 1, 1, 1], card.notSent ?? said);
  });

for (const said of [
  ...waitForApproval,
  ...unsure,
  'Email Dana after I give her the confirmation number, and ask her to quickly review the itinerary.',
  'Email Dana after I give her the confirmation number and ask her to check the dates and to quickly review the itinerary.',
  'Email Dana after I give her the confirmation number and ask her to check my dates and to quickly review the itinerary.',
  'Email Dana and ask her to confirm she received written approval from me yesterday.',
  'Email Dana and ask her to confirm she received my written approval before yesterday’s meeting.',
  'Email Dana and ask her to confirm she received my written approval before you called yesterday.',
  'Email Dana only with my approval.',
  'Email Dana only after you receive a written go-ahead from me.',
  'Email Dana and ask her to confirm she received my written approval before yesterday’s meeting, but only send after you receive the itinerary and my final sign-off.',
  'Email Dana and ask her to confirm she received my written approval before yesterday’s meeting, but only send after you receive the itinerary and a final sign-off from me.',
  'Email Dana and ask her to confirm she received my approval before the reply can go out.',
  'Email Dana and ask her to confirm she received my approval before the message may be sent.',
  'Email Dana and ask her to confirm she received my approval before the next release window.',
  'Email Dana only after I have explicitly approved it.',
  'Email Dana only after I give my explicit approval.',
  'Email Dana only after I give it my explicit approval.',
  'Email Dana only after I give you my written confirmation to send it.',
  'Email Dana only after I give you the booking number, email address, and my explicit approval.',
  'Email Dana only after I give her the itinerary and send you my written confirmation.',
  'Email Dana only with my written confirmation.',
  'Email Dana only with my written sign-off.',
  'Email Dana only after I sign off on the revised draft.',
  'Email Dana only after I give the draft a final review.',
  'Email Dana after I give her the code and ask her to wait until I give the draft a final review.',
  'Email Dana after I give her the code and ask her to wait — send only with written approval from me.',
  'Email Dana after I give her the code and ask her to wait, but to send it you need written approval directly from me.',
  'Email Dana only after I give this one my explicit approval.',
  'Email Dana only after I give her the confirmation number, the itinerary, and my explicit approval.',
  'Email Dana only after I give the revised draft my approval.',
  'Email Dana once I’ve granted approval.',
])
  test(`daemon.conditional: ${said}`, async (t) => {
    const { d, mails, draft } = await letters(t);
    const card = await draft(3, said);
    const uses = d.rows('SELECT uses FROM grants')[0]?.['uses'];
    const actions = d.rows('SELECT id FROM actions');
    assert.deepEqual([card.state, mails.taken.length, actions, uses], ['open', 0, [], 0]);
    assert.match(card.notSent ?? '', /wanted to see it first/);
  });

// Recreate the old editor's context and let 0177 and 0192 do their own backfills before the next upgrade.
function upgraded(
  root: string,
  next: Draft,
  loseFirst: boolean,
  history: 'modern' | 'unsigned' | 'before68' | 'unresolved' | 'native' = 'modern',
) {
  const db = openDatabase(':memory:', { waitMs: 0 });
  try {
    const all = shippedMigrations();
    const legacy = history === 'before68' || history === 'unresolved';
    migrate(
      db,
      all.filter((m) => m.version < (legacy ? 68 : 177)),
      0,
    );
    db.prepare('ATTACH ? AS sample').run([dataDir(root).database]);
    db.exec(`
      -- As in openStore, the first open writes the epoch after its migrations, before any decisions.
      INSERT INTO meta SELECT * FROM sample.meta WHERE key = 'epoch';
      INSERT INTO threads SELECT * FROM sample.threads;
      INSERT INTO actions SELECT * FROM sample.actions;
      INSERT INTO drafts SELECT * FROM sample.drafts;
      UPDATE drafts SET context = json_remove(context, '$.touched', '$.acted', '$.shown');
    `);
    if (legacy)
      db.exec(`INSERT INTO approvals
        SELECT id, action_id, decision, device_id, body, key_id, signature, consumed_at, expires_at, created_at
        FROM sample.approvals ORDER BY rowid`);
    else db.exec('INSERT INTO approvals SELECT * FROM sample.approvals');
    let missing = 0;
    if (loseFirst) {
      const approved = db
        .prepare(
          `SELECT seq FROM sample.events WHERE type = 'action.state' AND payload ->> 'state' = 'approved'
           AND payload ->> 'actionId' IN (SELECT action_id FROM approvals) ORDER BY seq`,
        )
        .all();
      assert.ok(approved.length > 1);
      missing = Number(approved[0]?.['seq']);
    }
    db.prepare(
      `INSERT INTO events (seq, thread_id, tseq, type, payload, at, created_at)
       SELECT seq, thread_id, tseq, type, payload, at, created_at FROM sample.events WHERE seq <> ?`,
    ).run([missing]);
    db.exec('DETACH sample');
    if (history === 'unsigned') db.exec('DELETE FROM approvals');
    if (history === 'unresolved' || history === 'native')
      db.exec("UPDATE events SET payload = '{}' WHERE type = 'approval.resolved'");
    if (history === 'native')
      db.exec(
        "UPDATE events SET payload = '{}' WHERE type = 'action.state' AND payload ->> 'state' = 'approved'",
      );
    const boundary = lastEvent(db);
    migrate(
      db,
      all.filter((m) => m.version <= 196),
      1,
    );
    // 0068 mistook the surviving Undo announcement for the signature. 0196 copied that number.
    if (legacy && loseFirst) {
      const row = db
        .prepare(
          `SELECT p.seq, d.context ->> 'acted' AS acted, h.context ->> 'acted' AS discarded
           FROM drafts d JOIN approvals p ON p.action_id = d.action_id
           JOIN drafts h ON h.state = 'discarded' WHERE d.state = 'sent'`,
        )
        .get();
      assert.ok(row && Number(row['seq']) > Number(row['discarded']));
      assert.equal(row['acted'], row['seq']);
    }
    migrate(db, all, 2);
    // Dispatch of a draft still in Undo will read the approval again.
    if (legacy && loseFirst) assert.equal(db.prepare('SELECT seq FROM approvals').get()?.['seq'], 0);
    return actsOn(db, next).map((a) => {
      assert.equal(a.n, boundary);
      return a.draftId;
    });
  } finally {
    db.close();
  }
}

for (const later of ['signature', 'discard'] as const)
  test(`daemon.decisions: ${later} came last, live and after upgrade`, async (t) => {
    const { d, mails, draft } = await letters(t);
    const a = await draft(1);
    const b = await draft(2);
    const p = (await d.phone.change('POST', `/drafts/${a.draftId}/prepare`, {
      rev: a.rev,
      text: a.text,
      target: a.target as unknown as JsonObject,
    })) as unknown as PrepareAnswer;
    const sign = () =>
      d.approve({ ...p, digestInput: canonicalJson({ ...p.content }) } as unknown as Parameters<
        WholeDaemon['approve']
      >[0]);
    if (later === 'discard') await sign();
    await d.phone.answer(b.cardId, { action: 'discard', rev: b.rev });
    if (later === 'signature') {
      await sign();
      await d.waited(UNDO_MS + 500);
    } else {
      await d.phone.change('POST', '/pause');
      const authority = d.phone.own({ kind: 'resume' }) as unknown as JsonObject;
      await d.phone.change('POST', '/resume', { authority });
      await d.phone.answer(a.cardId, { action: 'send_now', actionId: p.actionId });
    }
    const drafts = d.host.port('drafts');
    await until('the signed draft has gone', () => drafts.get(a.draftId).state === 'sent');
    assert.equal(mails.taken.length, 1);
    const next = drafts.get((await draft(3)).draftId);
    const live = d.store.readTx((r) => actsOn(r, next).map((act) => act.draftId));
    const uses = d.rows('SELECT uses FROM grants')[0]?.['uses'];
    await d.stop();
    const held = later === 'discard';
    const expected = held ? [b.draftId] : [];
    const after = upgraded(d.root, next, held);
    assert.deepEqual({ live, after }, { live: expected, after: expected });
    assert.deepEqual(
      [next.state, mails.taken.length, uses],
      held ? ['open', 1, 0] : ['sent', 2, 1],
      next.context.notSent,
    );
    if (held) assert.deepEqual(upgraded(d.root, next, true, 'unsigned'), expected);
    assert.deepEqual(upgraded(d.root, next, false, 'before68'), expected);
    assert.deepEqual(upgraded(d.root, next, false, 'native'), expected);
    if (held)
      assert.deepEqual(
        [upgraded(d.root, next, true, 'before68'), upgraded(d.root, next, true, 'unresolved')],
        [expected, expected],
      );
  });
