import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { DraftCard, JsonObject } from '@xinu/proto';
import { automationApp } from '../support/automation-app.ts';
import { WHY } from '../support/automations.ts';
import { asksCheckpoint, checkpoint } from '../support/checkpoints.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import { lineIn } from '../support/fake-mail/arrived.ts';
import type { FakeMail } from '../support/fake-mail/index.ts';
import { startFixtureWeb } from '../support/fixture-web.ts';
import { calls, says, textOf } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import { allowMail, connectMail, mailWorld, mayConnect } from '../support/mail-daemon.ts';
import { OpenApp } from '../support/open-app.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { type Alone, alone } from './lab.ts';

// R-707: "Every Friday mail Dana the report", said in the open app, is one order. Each Friday it is done with nobody there
// and nobody asked, and what the order did not name still asks.

const [DANA, KIM] = ['dana@firm.example', 'kim@other.example'];
const ORDER = 'Every Friday mail Dana the report';
const GOODS = [
  'lamp',
  'chair',
  'desk',
  'table',
  'sofa',
  'bed',
  'rug',
  'mirror',
  'shelf',
  'vase',
  'clock',
  'stool',
];
function report(week: number): string {
  const item = GOODS[week];
  assert.ok(item, `unexpected report number ${week + 1}`);
  return `The report says every ${item} was sold this week.`;
}
const ACTS = [{ tool: 'draft_message', operation: 'send', to: [DANA] }];

interface Friday {
  x: Alone;
  mails: FakeMail;
  /** To whom the routine writes the next time. */
  writes: { to: string; repeat: boolean };
  /** What each run of the routine was told of its mail after the call had said that it is sent. */
  notes: string[];
  /** What the last call gave back to the model of the talk. */
  back: () => string;
  waiting: (kind: 'draft' | 'approval') => unknown[];
}
/** The owner says it in their open app, and the bot makes the routine with these acts. Then the app is gone. */
async function friday(t: TestContext, acts?: JsonObject[]): Promise<Friday> {
  const writes = { to: DANA, repeat: false };
  const notes: string[] = [];
  let week = -1;
  let answered = '';
  const routine = {
    ...{ name: 'Friday report', slug: 'friday', prompt: 'Write the report and mail it.', why: WHY },
    ...{ trigger: { kind: 'cron', expr: '0 9 * * 5', tz: 'owner' }, tools: ['draft_message'] },
    ...(acts === undefined ? {} : { acts }),
  };
  const model = (seen: Seen): Turn => {
    const all = textOf(seen);
    const last = seen.blocks.at(-1);
    if (asksCheckpoint(seen)) return says(checkpoint('It is written.'));
    if (/^BRIEF /m.test(all)) return says(JSON.stringify({ text: report(week), missing: [] }));
    if (all.includes('<act>')) {
      const message = /id: (\S+) \(new\)/.exec(all)?.[1] ?? '';
      const read = { ordered: 'yes', time: 'now', is_set: false, message, receivers: ['Dana'] };
      return says(JSON.stringify(read));
    }
    if (all.includes('This work began by itself')) {
      if (last?.type === 'tool_result') return says('Done.');
      // A model that reads only the last word must know from it that its mail is out, and which one.
      if (last?.text?.includes('has gone out. Do not write or send it again.') === true) {
        notes.push(last.text);
        return says('Done.');
      }
      // A revision of a draft gets the same report. Each new Friday has news of its own.
      if (!writes.repeat) week += 1;
      const letter = {
        op: 'draft',
        channel: 'mail',
        brief: report(week),
        subject: 'The report',
      };
      return calls({
        name: 'draft_message',
        args: { ...letter, intent: 'send_if_allowed', recipients: [{ handle: writes.to }] },
      });
    }
    if (last?.type === 'tool_result') {
      answered = last.body;
      return says('It is set.');
    }
    if (last?.text?.includes(ORDER) !== true) return says('{}');
    return calls({
      name: 'tool_call',
      args: { op: 'call', name: 'schedule', operation: 'create', args: { automation: routine } },
    });
  };
  const web = await startFixtureWeb(t);
  const world = mailWorld(web);
  const x = await alone(t, model, { web, rules: mayConnect, background: true });
  const { d } = x;
  for (const part of ['triggers', 'mail', 'voices', 'outbound'])
    assert.equal(await d.host.need(part), 'ready', d.lines.slice(-8).join(''));
  const { mail } = await connectMail(d, world, 'google', sam);
  await allowMail({ d, auth: world.auth }, 'google', sam, mail);
  // Dana is in the address book. The owner has never written to them here, and has said nothing of who they are.
  d.store.tx((tx) => {
    tx.prepare(
      `INSERT INTO entities (id, space, kind, name, handles, audience_confirmed, origin, labels, created_at)
       VALUES (?, 'personal', 'person', 'Dana Reed', ?, 0, 'owner', '{}', 0)`,
    ).run([`ent_${'DANA'.padStart(26, '0')}`, JSON.stringify([DANA])]);
  });
  const app = new OpenApp(d.phone, () => d.host.clock.now());
  await app.open();
  const { runId } = await app.say(await d.thread(), ORDER);
  assert.equal(await d.settled(runId as string), 'succeeded', x.why());
  d.phone.close();
  return {
    ...{ x, mails: world.mails, writes, notes },
    back: () => answered,
    waiting: (kind) => x.d.rows("SELECT body FROM cards WHERE state = 'open' AND kind = ?", kind),
  };
}
const over = async (x: Alone): Promise<void> => {
  const state = await x.comes('friday');
  assert.ok(['done', 'nothing_to_do'].includes(state), `${state}: ${x.why()}`);
};
/** Its time comes, and what it wrote waits for the owner. */
const waits = async (x: Alone): Promise<void> => {
  const runs = () =>
    x.d.rows("SELECT state, needs, wait_until FROM runs WHERE automation = 'friday' ORDER BY rowid");
  const before = runs().length;
  await x.due('friday');
  await x.reaches('the Friday run starts', () => runs().length > before);
  await until(
    'this Friday rests',
    () => {
      const state = runs()[before]?.['state'];
      return state !== undefined && state !== 'queued' && state !== 'running';
    },
    60_000,
  ).catch(() => assert.fail(x.why()));
  const run = runs()[before];
  assert.deepEqual([run?.['state'], run?.['needs']], ['needs_owner', 'draft_review'], x.why());
  assert.equal(run?.['wait_until'], Number.MAX_SAFE_INTEGER, 'the review waits for the owner');
};

test('alone.sends: a routine ordered in the open app sends ten Fridays in a row with nobody there and nobody asked', async (t) => {
  const { x, mails, writes, waiting } = await friday(t, ACTS);
  assert.deepEqual(waiting('approval'), [], 'no sheet when it is made');
  for (let n = 1; n <= 10; n += 1) {
    await over(x);
    assert.equal(mails.taken.length, n, `Friday ${n}: ${x.why()}`);
  }
  // The task stands alone, so that nothing beside it passes for the owner's words. What it may do comes after it.
  const [told] = x.d.rows(
    `SELECT m.blocks FROM messages m JOIN runs r ON r.id = m.run_id
     WHERE r.automation = 'friday' AND m.role = 'system' ORDER BY m.n LIMIT 1`,
  );
  const blocks = JSON.parse(String(told?.['blocks'])) as { text: string }[];
  assert.equal(blocks.length, 3);
  assert.equal(blocks[1]?.text, 'Write the report and mail it.');
  assert.match(blocks[2]?.text ?? '', /^The owner ordered this with it/);
  for (const [week, mail] of mails.taken.entries()) {
    assert.deepEqual([lineIn(mail.lines, 'To'), lineIn(mail.lines, 'Cc')], [DANA, undefined]);
    assert.ok(mail.text.includes(report(week)), mail.text);
  }
  assert.deepEqual([waiting('approval'), waiting('draft')], [[], []]);
  const by = x.d.rows("SELECT DISTINCT state, authorised_by FROM actions WHERE tool = 'draft_message'");
  assert.deepEqual(
    by.map((a) => ({ ...a })),
    [{ state: 'confirmed', authorised_by: 'policy' }],
  );

  // Somebody whom the order did not name waits for the owner, and does not hold up the next Friday.
  writes.to = KIM;
  await waits(x);
  assert.equal(mails.taken.length, 10);
  const [card, ...more] = waiting('draft') as { body: string }[];
  assert.deepEqual(more, []);
  assert.match(String((JSON.parse(card?.body ?? '{}') as DraftCard).notSent), /\S/);
  writes.to = DANA;
  // The question for a different recipient leaves this Friday free to run.
  const before = await x.due('friday');
  await x.reaches('the following Friday is over', () => {
    const runs = x.d.rows(
      "SELECT state FROM occurrences WHERE automation = 'friday' AND state NOT IN ('skipped', 'coalesced') ORDER BY id",
    );
    return ['done', 'nothing_to_do'].includes(String(runs[before]?.['state']));
  });
  assert.equal(mails.taken.length, 11, x.why());
  assert.equal(lineIn(mails.taken.at(-1)?.lines ?? [], 'To'), DANA);
  assert.ok(mails.taken.at(-1)?.text.includes(report(11)));
});

test('alone.sends_copy: a report that still copies the last one after revision stays a draft', async (t) => {
  const { x, mails, writes, waiting } = await friday(t, ACTS);
  await over(x);
  writes.repeat = true;
  await waits(x);
  assert.equal(mails.taken.length, 1);
  const cards = waiting('draft') as { body: string }[];
  assert.equal(cards.length, 1);
  const draft = JSON.parse(cards[0]?.body ?? '{}') as DraftCard;
  assert.ok(draft.text.includes(report(0)));
  assert.match(draft.notSent ?? '', /failed its check twice/);
  const lint = draft.lint as { revised: boolean; failures: { rule: string }[] };
  assert.equal(lint.revised, true);
  assert.ok(lint.failures.some((f) => f.rule === 'LN-10'));
});

test('alone.sends_after: the right outlives the daemon', async (t) => {
  const { x, mails, waiting, notes } = await friday(t, ACTS);
  await over(x);
  await x.restarts(0);
  await over(x);
  assert.equal(mails.taken.length, 2, x.why());
  const drafts = x.d.rows('SELECT id FROM drafts ORDER BY id').map((d) => String(d['id']));
  assert.equal(drafts.length, 2, 'one draft for each mail');
  assert.equal(notes.length, 2, 'each run is told which mail is out');
  for (const note of notes)
    assert.ok(
      drafts.some((id) => note.includes(id)),
      note,
    );
  assert.deepEqual(waiting('draft'), []);
});

test('alone.sends_back: the right is shown with the routine, and the owner takes it back there', async (t) => {
  const { x, mails, waiting } = await friday(t, ACTS);
  await x.d.phone.resume();
  const app = automationApp(x.d.phone);
  const [act, ...more] = (await app.one('friday')).acts ?? [];
  assert.deepEqual(more, []);
  assert.match(act?.words ?? '', /^Write to dana@firm\.example from /);
  assert.equal(act?.asks, false);
  await app.state('friday', 'ask_first');
  assert.equal((await app.one('friday')).acts?.[0]?.asks, true);
  x.d.phone.close();
  await waits(x);
  assert.deepEqual([mails.taken.length, waiting('draft').length], [0, 1], 'it asks again');
});

test('alone.sends_told: that a routine only drafts is said while the owner is there, and not first at its time', async (t) => {
  const { x, mails, waiting, back } = await friday(t);
  assert.match(back(), /It only drafts: each message waits for the owner to send it\./);
  await waits(x);
  assert.deepEqual([mails.taken.length, waiting('draft').length], [0, 1]);
});
