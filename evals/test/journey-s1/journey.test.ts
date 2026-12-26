import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { starter } from '../../../daemon/src/bots/starters.ts';
import { systemClock } from '../../../daemon/src/clock.ts';
import { dayOf, ownerZone } from '../../../daemon/src/engine/zone.ts';
import { signed } from '../../../daemon/test/support/engine-start.ts';
import { sam, samAtWork } from '../../../daemon/test/support/fake-auth/profiles.ts';
import { FakeCalendars } from '../../../daemon/test/support/fake-calendar/index.ts';
import { lineIn } from '../../../daemon/test/support/fake-mail/arrived.ts';
import { proofLines } from '../../../daemon/test/support/fake-mail/index.ts';
import { textOf } from '../../../daemon/test/support/loop-lab.ts';
import {
  type MailDaemon,
  allowMail,
  knowsWhose,
  mailDaemon,
  tapSend,
} from '../../../daemon/test/support/mail-daemon.ts';
import { until } from '../../../daemon/test/support/model-lab.ts';
import { putBot, putFact } from '../../../daemon/test/support/put-bot.ts';
import { Refused } from '../../../daemon/test/support/scripted-client.ts';
import type { Turn } from '../../../daemon/test/support/scripted-provider/script.ts';
import type { DraftCard, JsonObject, PrepareAnswer } from '../../../proto/gen/ts/index.ts';
import { canonicalJson } from '../../../proto/src/signing.ts';
import { calls, says } from '../../src/world/story.ts';

// S1, on what ships. Played are the mailbox, the calendar, the sign-in, the model and Xinu Host.

const HOUR = 60 * 60_000;
/** The owner's undo time (contracts, section 11), and a little more. */
const UNDONE_BY = 10_500;
const [DANA, KIM] = ['dana@firm.example', 'kim@birch.example'];
const ASKS =
  'Follow up with the investor I met on Tuesday. Send the revenue number. Then introduce us to the partner they mentioned.';
const FIGURE = '3.9 EUR m, as of 30 November 2026';
const FOLLOWS =
  'Our revenue was €3.9m as of 30 November 2026, and we are on plan with the rest. The full report follows on Friday this week.';
const MEETS =
  'Dana Reed told me that you look at tools for small teams. We build exactly that, and I would like to show you how it works.';
const SECRET = 'The birthday party of Dana is a surprise.';
const [MEETING, LESSON] = ['First talk with Firm Partners', 'Piano lesson'];

type Shown = DraftCard & { cardId: string; cardState: string };
interface Story extends MailDaemon {
  account: string;
  calendars: FakeCalendars;
  /** What the model says next. */
  next: Turn[];
  run(): string;
  /** The drafts of the run in their order, each as its card is now. */
  drafts(): Shown[];
  /** The rows of a tracker as the phone shows them. */
  rowsOf(slug: string): Promise<{ id: string; rev: number; data: JsonObject }[]>;
  start(): Promise<void>;
}

const track = (operation: string, args: JsonObject): Turn =>
  calls('tool_call', { op: 'call', name: 'tracker', operation, args });
const writes = (text: string): Turn => says(JSON.stringify({ text, missing: [] }));
/** The last Tuesday before today, as the owner has it. */
function tuesday({ d }: Pick<MailDaemon, 'd'>): { day: string; zone: string } {
  const zone = d.store.readTx(ownerZone);
  const today = Temporal.PlainDate.from(dayOf(d.host.clock.now(), zone).name);
  return { day: today.subtract({ days: (today.dayOfWeek + 5) % 7 || 7 }).toString(), zone };
}

/** The Fundraising bot in Work, with a pipeline and figures that it and the owner have kept, and a mail of the investor. */
async function story(t: TestContext): Promise<Story> {
  const next: Turn[] = [];
  const x = await mailDaemon(
    t,
    (seen) => {
      const asked = textOf(seen);
      if (!/^BRIEF /m.test(asked)) return next.shift();
      return writes(/first note to/i.test(asked) ? MEETS : FOLLOWS);
    },
    { spaces: ['personal', 'work'] },
  );
  const { d, mails } = x;
  const calendars = new FakeCalendars(x.web, systemClock, x.auth);
  for (const name of ['bots', 'memory', 'voices', 'trackers', 'mail', 'calendar-contacts', 'outbound'])
    assert.equal(await d.host.need(name), 'ready', d.lines.slice(-8).join(''));
  const { mail: account } = await x.connect('google', samAtWork, 'work', ['google_calendar']);
  await allowMail(x, 'google', samAtWork, account);
  await x.connect('google', sam, 'personal', ['google_calendar']);
  const read = d.rows("SELECT id FROM accounts WHERE kind = 'calendar'").map((a) => String(a['id']));
  assert.equal(read.length, 2);
  for (const id of read) await knowsWhose(d, id);
  // On Tuesday there was the meeting in Work, and something of the owner's own that is no matter of this bot.
  const { day, zone } = tuesday(x);
  calendars.book(samAtWork).put({
    ...{ title: MEETING, start: { at: `${day}T10:00`, zone } },
    guests: [{ address: DANA, name: 'Dana Reed', answer: 'accepted' }],
  });
  calendars.book(sam).put({ title: LESSON, start: { at: `${day}T18:00`, zone } });
  d.store.tx((tx) => {
    const at = d.host.clock.now();
    const { soul } = starter('fundraising').profile;
    putBot(d.host, tx, { slug: 'fundraising', soul, spaces: ['work'], at });
    const allowed = ['draft_message', 'mail', 'calendar'];
    signed(tx, { kind: 'bot_permission', key: 'fundraising.tools.allow', value: allowed, at });
    // The owner has let mail go out without a question. A stranger is asked about all the same.
    signed(tx, { kind: 'thing_setting', key: '*/*/draft_message.send', value: 'allow', at });
    tx.prepare(
      `INSERT INTO entities (id, space, kind, name, handles, audience, audience_confirmed, origin, labels, created_at)
       VALUES ('ent_00000000000000000000000001', 'work', 'person', 'Dana Reed', ?, 'investor', 1, 'owner', '{}', 0)`,
    ).run([JSON.stringify([DANA])]);
    putFact(tx, {
      ...{ id: 'fct_00000000000000000000000001', scope: 'space:personal', space: 'personal' },
      ...{ subject: 'Dana Reed', value: SECRET, since: at - HOUR },
    });
  });
  const thread = async (): Promise<string> => {
    const made = await d.phone.change('POST', '/threads', { bot: 'fundraising', space: 'work' });
    return (made['thread'] as { id: string }).id;
  };
  const tell = async (words: string, ...turns: Turn[]): Promise<void> => {
    next.push(...turns, says('It is written down.'));
    assert.equal(await d.ask(await thread(), words), 'succeeded', d.lines.slice(-8).join(''));
    next.length = 0;
  };
  // What was there before: a row for the investor, a draft figure of the bot and the approved one of the owner.
  await tell(
    'Put Dana Reed of Firm Partners into the pipeline. We had a meeting.',
    track('upsert', {
      collection: 'pipeline',
      key: { firm: 'Firm Partners', contact: 'Dana Reed' },
      values: { stage: 'meeting' },
    }),
  );
  await tell(
    'Our revenue for December 2026 is 4.4 EUR m so far.',
    track('upsert', {
      collection: 'company-metrics',
      key: { metric: 'revenue', period: 'December 2026' },
      values: { value: 4.4, unit: 'EUR m' },
    }),
  );
  const values = { metric: 'revenue', period: 'November 2026', value: 3.9, unit: 'EUR m' };
  await d.phone.change('POST', '/trackers/work/company-metrics/records', {
    op: { type: 'upsert', values: { ...values, status: 'approved', as_of: '2026-11-30' } },
  });
  mails.box(samAtWork).put({
    ...{ id: 'm-1', thread: 't-1', at: d.host.clock.now() - HOUR, subject: 'Our talk on Tuesday' },
    text: `Good to meet you. What was your revenue last month? You should also talk to Kim Birch at Birch Capital, ${KIM}.`,
    headers: proofLines('google', 'firm.example'),
  });
  let run = '';
  return {
    ...{ ...x, account, calendars, next },
    run: () => run,
    drafts: () =>
      d
        .rows("SELECT id, state, body FROM cards WHERE kind = 'draft' AND run_id = ? ORDER BY id", run)
        .map((c) => ({
          ...(JSON.parse(String(c['body'])) as DraftCard),
          ...{ cardId: String(c['id']), cardState: String(c['state']) },
        })),
    async rowsOf(slug) {
      const { rows } = await d.phone.call('GET', `/trackers/work/${slug}`);
      return rows as unknown as { id: string; rev: number; data: JsonObject }[];
    },
    async start() {
      const ref = { channel: 'mail', account, threadId: 't-1', messageId: 'm-1' };
      next.push(
        calls('tool_call', {
          ...{ op: 'call', name: 'calendar', operation: 'list' },
          args: { from: day, to: day },
        }),
        calls('tool_call', {
          op: 'call',
          name: 'mail',
          operation: 'search',
          args: { query: { from: DANA } },
        }),
        calls('tool_call', { op: 'call', name: 'mail', operation: 'read', args: { ref } }),
        track('query', { collection: 'company-metrics' }),
        calls('draft_message', {
          ...{ op: 'draft', channel: 'mail', recipients: [{ handle: DANA }], thread: ref },
          ...{
            brief: 'give the revenue that they asked for',
            points: [`revenue ${FIGURE}`, 'the full report follows on Friday this week'],
          },
          intent: 'send_if_allowed',
        }),
      );
      const { runId } = await d.phone.send(await thread(), ASKS);
      run = runId as string;
      assert.equal(await d.settled(run), 'needs_owner', d.lines.slice(-8).join(''));
      assert.equal(next.length, 0);
    },
  };
}
const introduces = calls('draft_message', {
  ...{ op: 'draft', channel: 'mail', recipients: [{ handle: KIM, entity: 'Kim Birch' }] },
  ...{ brief: 'a first note to Kim Birch, whom Dana Reed has named', subject: 'Tools for small teams' },
  intent: 'send_if_allowed',
});
const flagged = (s: Shown, flag: string): boolean => (s.flags as string[]).includes(flag);
const claimsOf = (x: Story, s: Shown): JsonObject[] =>
  JSON.parse(
    String(x.d.rows('SELECT claims FROM drafts WHERE id = ?', s.draftId)[0]?.['claims']),
  ) as JsonObject[];
/** The day on which a send went, as the owner has it. */
function dayOfSend({ d }: Story, actionId: string): string {
  const [a] = d.rows('SELECT state, dispatched_at FROM actions WHERE id = ?', actionId);
  assert.equal(a?.['state'], 'confirmed');
  return dayOf(Number(a['dispatched_at']), d.store.readTx(ownerZone)).name;
}
const first = (all: Shown[]): Shown => all[0] ?? assert.fail('there is no draft');

test('S1: a follow-up with the approved figure and a first note go out, each after one signature, and both rows have today', async (t) => {
  const x = await story(t);
  const { d, mails } = x;
  const { phone } = d;
  const before = d.script.seen.length;
  await x.start();

  // -- The follow-up: the voice for investors, the approved figure with its date, and nothing sent.
  const follow = first(x.drafts());
  assert.deepEqual([follow.voice, follow.state], ['work-investor', 'open']);
  assert.match(follow.text, /€3\.9m as of 30 November 2026/);
  assert.equal((follow.lint as { passed?: boolean }).passed, true, JSON.stringify(follow.lint));
  assert.ok(!flagged(follow, 'claim_open') && !flagged(follow, 'first_contact'), follow.flags.join());
  const approved = (await x.rowsOf('company-metrics')).find((r) => r.data['status'] === 'approved');
  assert.deepEqual(
    claimsOf(x, follow).map((c) => [c['recordId'], c['asOf']]),
    [[approved?.id, '2026-11-30']],
  );
  const asked = d.script.seen.slice(before).map(textOf);
  // Whom the owner met is said by the calendar, before any mail was read.
  const met = asked.find((s) => s.includes(MEETING)) ?? assert.fail('the meeting of Tuesday was not found');
  assert.match(met.slice(met.indexOf(MEETING)), new RegExp(DANA));
  assert.ok(!met.includes('Good to meet you'), 'the mail comes after it');
  const heard = asked.join('\n');
  assert.ok(heard.includes(FIGURE), 'the bot was given the words for the figure');
  // A time of day has such numbers too, as in 16:33:34.426.
  assert.doesNotMatch(heard, /(?<!\d)4\.4(?!\d)/, 'and not the draft one');
  await d.waited(UNDONE_BY);
  assert.deepEqual([mails.taken, d.rows('SELECT id FROM actions')], [[], []], 'nothing goes by itself');

  // -- Another figure is said on the card. An edit makes a "Send" that was begun useless.
  await phone.answer(follow.cardId, {
    ...{ action: 'edit', rev: follow.rev, text: follow.text.replace('3.9', '4.4') },
  });
  const wrong = first(x.drafts());
  assert.ok(flagged(wrong, 'claim_open'));
  assert.equal(wrong.grantMaySend, false);
  await phone.answer(follow.cardId, { action: 'edit', rev: wrong.rev, text: follow.text });
  const right = first(x.drafts());
  assert.ok(!flagged(right, 'claim_open'));
  const begun = (await phone.change('POST', `/drafts/${right.draftId}/prepare`, {
    ...{ rev: right.rev, text: right.text, target: right.target as unknown as JsonObject },
  })) as unknown as PrepareAnswer;
  const final = right.text.replace('on Friday this week', 'on Thursday this week');
  assert.notEqual(final, right.text);
  await phone.answer(follow.cardId, { action: 'edit', rev: first(x.drafts()).rev, text: final });
  const late = { ...begun, digestInput: canonicalJson({ ...begun.content }) };
  await assert.rejects(d.approve(late as unknown as Parameters<typeof d.approve>[0]), Refused);

  // -- One tap, ten seconds, one mail.
  x.next.push(introduces);
  const { actionId: one } = await tapSend(d, first(x.drafts()));
  assert.equal(mails.taken.length, 0, 'there is still time to undo it');
  const pipeline = async (firm: string): Promise<JsonObject> =>
    (await x.rowsOf('pipeline')).find((r) => r.data['firm'] === firm)?.data ?? {};
  assert.equal((await pipeline('Firm Partners'))['last_contact'] ?? null, null);
  await d.waited(UNDONE_BY);
  await until('the first note is on its card', () => x.drafts().length === 2);
  assert.equal(first(x.drafts()).state, 'sent');
  assert.equal((await pipeline('Firm Partners'))['last_contact'], dayOfSend(x, one));

  // -- The first note: a stranger, whom the owner is asked about although mail may go without a question.
  await until(
    'the run waits once more',
    () => d.rows('SELECT state FROM runs WHERE id = ?', x.run())[0]?.['state'] === 'needs_owner',
  );
  const note = x.drafts()[1] ?? assert.fail();
  assert.ok(flagged(note, 'first_contact'), note.flags.join());
  assert.ok(flagged(note, 'from_outside'), 'the address is from the mail, and the card says so');
  assert.match(note.text, /^Hi Kim,/);
  assert.equal((note.lint as { passed?: boolean }).passed, true, JSON.stringify(note.lint));
  await d.waited(UNDONE_BY);
  assert.deepEqual([mails.taken.length, note.state], [1, 'open']);
  x.next.push(
    track('upsert', {
      collection: 'pipeline',
      key: { firm: 'Birch Capital', contact: KIM },
      values: { next_step: 'talk to Kim Birch' },
    }),
    says('Both are out, and Birch Capital is in the pipeline.'),
  );
  const { actionId: two } = await tapSend(d, note);
  await d.waited(UNDONE_BY);
  assert.equal(await d.settled(x.run(), 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));

  // -- What was to come of it.
  assert.deepEqual(
    mails.taken.map((m) => [m.who, lineIn(m.lines, 'To'), m.text, lineIn(m.lines, 'X-Action-Ref')]),
    [
      [samAtWork.id, DANA, final, one],
      [samAtWork.id, KIM, note.text, two],
    ],
  );
  const figures = mails.taken.flatMap((m) => m.text.match(/[€$]\s?\d[\d.,]*\w*/g) ?? []);
  assert.deepEqual(figures, ['€3.9m']);
  await until('the row of the new firm has its day', () =>
    d
      .rows("SELECT data FROM records WHERE collection = 'pipeline'")
      .every((r) => /last_contact/.test(String(r['data']))),
  );
  assert.equal((await pipeline('Birch Capital'))['last_contact'], dayOfSend(x, two));
  const styles = d.rows('SELECT draft_id, kind FROM style_events');
  assert.ok(styles.some((s) => s['draft_id'] === follow.draftId && s['kind'] === 'edited'));
  // Nothing of Personal was recalled, and none of it went to the model.
  assert.doesNotMatch(JSON.stringify(d.rows('SELECT items, labels FROM recall_log')), /personal|fct_0/);
  const seen = JSON.stringify(d.script.seen);
  assert.deepEqual([seen.includes(SECRET), seen.includes(LESSON)], [false, false]);
  assert.deepEqual(x.calendars.writes(), [], 'the calendar was only read');
});

test('S1: undone within ten seconds nothing leaves; answered elsewhere the card says so, and it goes when the owner sends it anyway', async (t) => {
  const x = await story(t);
  const { d, mails } = x;
  await x.start();
  const draft = first(x.drafts());
  const { actionId } = await tapSend(d, draft);
  await d.waited(UNDONE_BY - 5000);
  await d.phone.answer(draft.cardId, { action: 'undo', actionId });
  await d.waited(2 * UNDONE_BY);
  const back = first(x.drafts());
  assert.deepEqual([mails.taken.length, back.state, back.text], [0, 'open', draft.text]);
  const last = async (): Promise<unknown> => (await x.rowsOf('pipeline'))[0]?.data['last_contact'] ?? null;
  assert.equal(await last(), null);

  // The owner answers from another mail program, and looks at the card again.
  mails.box(samAtWork).sent({ thread: 't-1', at: d.host.clock.now(), text: 'I write to you tomorrow.' });
  await d.phone.change('POST', `/cards/${draft.cardId}/seen`, {});
  await until('the card says it', () => flagged(first(x.drafts()), 'you_replied'));
  assert.match(
    first(x.drafts()).notes?.find((n) => n.flag === 'you_replied')?.text ?? '',
    /^You wrote there yourself, /,
  );
  x.next.push(says('It is out.'));
  const anyway = await tapSend(d, first(x.drafts()));
  await d.waited(UNDONE_BY);
  assert.equal(await d.settled(x.run(), 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
  assert.deepEqual(
    mails.taken.map((m) => [lineIn(m.lines, 'To'), m.text]),
    [[DANA, draft.text]],
  );
  assert.equal(await last(), dayOfSend(x, anyway.actionId));
});
