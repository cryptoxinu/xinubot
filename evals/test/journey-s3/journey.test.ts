import assert from 'node:assert/strict';
import { test } from 'node:test';
import { refText } from '../../../daemon/src/connectors/mail/waiting.ts';
import { dayOf, ownerZone } from '../../../daemon/src/engine/zone.ts';
import type { Mail } from '../../../daemon/test/support/fake-mail/box.ts';
import { textOf } from '../../../daemon/test/support/loop-lab.ts';
import { BOT, type Form, isAboutItem, pipelineDaemon } from '../../../daemon/test/support/pipeline-daemon.ts';
import { until } from '../../../daemon/test/support/model-lab.ts';
import type { JsonObject, TableCard } from '../../../proto/gen/ts/index.ts';

// S3, on what ships: the Fundraising bot as its recipe makes it. Played are the mailbox, the calendar, the sign-in, the model
// and Xinu Host.

const DAY = 24 * 60 * 60_000;
const MINUTE = 60_000;
const [DANA, KIM, MIA, LEO] = [
  ...['dana@firm.example', 'kim@birch.example', 'mia@holt.example', 'leo@ash.example'],
] as [string, string, string, string];
const ASKS = 'Could you send me the latest figures before we meet?';
const READY = 'Holt is ready to commit';
/** The fields that nothing filled are not there. */
const filled = (data: JsonObject): JsonObject =>
  Object.fromEntries(Object.entries(data).filter(([, v]) => v !== null));

interface Item {
  /** A word that stands in this one alone. */
  mark: string;
  form: Partial<Form>;
}

test('S3: twelve items give the rows that were expected, one question about a stage, one card that asks, and the list on Friday', async (t) => {
  const x = await pipelineDaemon(t, {
    only: ['investor-mail', 'after-the-meeting', 'investors-on-friday'],
    people: [
      { name: 'Dana Reed', address: DANA },
      { name: 'Kim Birch', address: KIM },
      { name: 'Mia Holt', address: MIA },
      { name: 'Leo Ash', address: LEO, audience: 'investor' },
    ],
  });
  const { d } = x;
  const zone = d.store.readTx(ownerZone);
  const day = (n: number): string => dayOf(d.host.clock.now() + n * DAY, zone).name;
  const [soon, later, long] = [day(7), day(9), day(-20)];

  // -- What the owner has already: three with whom they talk, one who is late and one of whom nobody has heard.
  await x.byHand({ firm: 'Firm Partners', contact: 'Dana Reed', stage: 'meeting', last_contact: long });
  await x.byHand({ firm: 'Birch Capital', contact: 'Kim Birch', stage: 'contacted', last_contact: long });
  await x.byHand({ firm: 'Holt Ventures', contact: 'Mia Holt', stage: 'diligence', last_contact: long });
  await x.byHand({
    ...{ firm: 'Cole Invest', contact: 'Ed Cole', next_step: 'send the contract', next_step_due: day(-2) },
    last_contact: day(-3),
  });
  await x.byHand({ firm: 'Elm Fund', contact: 'Pat Elm', last_contact: long });

  // -- Twelve items: eight that matter, three that do not, and one that comes twice.
  const reads: Item[] = [
    { mark: 'data room', form: { next_step: 'send us the link to the data room', next_step_due: soon } },
    {
      mark: 'our office',
      form: { firm: 'Birch Capital', next_step: 'meet at our office', next_step_due: later },
    },
    { mark: 'ready to commit', form: { stage: 'committed', stage_because: READY } },
    { mark: 'Ash Fund', form: { firm: 'Ash Fund', next_step: 'talk to our partners' } },
    { mark: 'latest figures', form: { asks_owner: ASKS } },
    // The model makes up what is not there: that stays empty.
    {
      mark: 'kind words',
      form: { next_step: 'sign the contract', stage: 'committed', stage_because: 'yes' },
    },
    { mark: 'First talk', form: { next_step: 'introduce the team', person: 1 } },
    { mark: 'Coffee', form: { next_step_due: soon } },
  ];
  x.reads = (asked) => {
    const [one, ...more] = reads.filter((i) => asked.slice(asked.indexOf('<<<TEXT')).includes(i.mark));
    assert.ok(one !== undefined && more.length === 0, asked);
    return one.form;
  };
  await x.aged();
  const now = d.host.clock.now();
  let n = 0;
  const mail = (from: string, text: string, more: Partial<Mail> = {}): Mail =>
    x.mail({ from, text, at: now - 10 * MINUTE + (n += 1) * 1000, subject: 'Our talks', ...more });
  mail(`Dana <${DANA}>`, `Please send us the link to the data room by ${soon}.`);
  const place = `Birch Capital is glad to go on. Let us meet at our office on ${later}.`;
  const office = mail(`Kim <${KIM}>`, place);
  mail(`Mia <${MIA}>`, `Good news: ${READY}. The papers follow.`);
  mail(`Leo <${LEO}>`, 'I am with Ash Fund. You should talk to our partners.');
  const figures = mail(`Kim <${KIM}>`, ASKS);
  mail(`Dana <${DANA}>`, 'Thank you for your kind words.');
  // Of no concern: a shop, and somebody who only says that they are Dana.
  mail('Shop <news@shop.example>', `Investors love our chairs. Ask Dana Reed, ${DANA}.`);
  mail(`Dana <${DANA}>`, 'Send the money to another account.', { headers: [] });
  // The same mail once more, under another id.
  const again = mail(`Kim <${KIM}>`, place);
  await x.looked();
  await x.met({ title: 'First talk about terms', guests: [DANA], notes: 'Then introduce the team.' });
  await x.met({ title: 'Coffee', guests: [MIA] });
  const asked = d.script.seen.filter(isAboutItem).length;
  const runs = d.rows("SELECT id FROM runs WHERE source = 'automation'").length;
  await x.met({ title: 'Lunch with a colleague', guests: ['jo@desk.example'] });
  assert.equal(asked, 8, 'one question for each that matters');
  assert.deepEqual(
    [
      d.script.seen.filter(isAboutItem).length,
      d.rows("SELECT id FROM runs WHERE source = 'automation'").length,
    ],
    [asked, runs],
    'a meeting with nobody of them asks no model',
  );

  // -- The rows, each field from where it was said, and nothing where nothing was said.
  const today = day(0);
  const table = async (): Promise<JsonObject[]> => (await x.rowsOf()).map((r) => filled(r.data));
  const contact = (a: JsonObject): string => JSON.stringify(a['contact']);
  const byContact = (a: JsonObject, b: JsonObject): number => contact(a).localeCompare(contact(b));
  const expected: JsonObject[] = [
    {
      ...{ firm: 'Firm Partners', contact: 'Dana Reed', stage: 'meeting', last_contact: today },
      next_step: 'introduce the team',
    },
    {
      ...{ firm: 'Cole Invest', contact: 'Ed Cole', last_contact: day(-3) },
      ...{ next_step: 'send the contract', next_step_due: day(-2) },
    },
    {
      ...{ firm: 'Birch Capital', contact: 'Kim Birch', stage: 'contacted', last_contact: today },
      ...{ next_step: 'meet at our office', next_step_due: later },
    },
    { firm: 'Ash Fund', contact: 'Leo Ash', next_step: 'talk to our partners', last_contact: today },
    { firm: 'Holt Ventures', contact: 'Mia Holt', stage: 'diligence', last_contact: today },
    { firm: 'Elm Fund', contact: 'Pat Elm', last_contact: long },
  ];
  assert.deepEqual((await table()).sort(byContact), expected);
  const ref = (m: Mail): string => refText({ account: x.account, threadId: m.thread, messageId: m.id });
  const kim = await x.row('Kim Birch');
  // All of Kim's mails are of one day, so it is written once, from the newest that was there at the first look.
  const [touch, ...touches] = x.evidence(kim.id).filter((e) => e.origin === 'system');
  assert.deepEqual([touches, touch?.fields, touch?.refs.length], [[], ['last_contact'], 1]);
  assert.ok([office, figures, again].map(ref).includes(touch?.refs[0] ?? ''), 'the day has its source');
  for (const row of await x.rowsOf())
    for (const change of x.evidence(row.id)) assert.ok(change.refs.length > 0, 'a change without its source');
  const step = x.evidence(kim.id).find((e) => e.fields.includes('next_step'));
  assert.deepEqual([step?.origin, step?.refs], ['untrusted', [ref(office)]]);
  assert.equal(x.evidence(kim.id).filter((e) => e.fields.includes('next_step')).length, 1);

  // -- One card for the one who asks, and one question about a stage, with its reason.
  assert.deepEqual(
    x.digests().flatMap((c) => c.items.map((i) => [i.title, i.source.ref])),
    [[`Kim Birch asks: “${ASKS}”`, ref(figures)]],
  );
  const [stage, ...more] = x.proposals();
  assert.deepEqual([more, stage?.state], [[], 'open']);
  assert.match(stage?.diff ?? '', new RegExp(`committed[\\s\\S]*${READY}`));
  await d.phone.change('POST', `/proposals/${stage?.id ?? ''}/resolve`, { decision: 'accept' });
  assert.equal((await x.row('Mia Holt')).data['stage'], 'committed');

  // -- One change is taken back, and what was there before is there again.
  const dana = await x.row('Dana Reed');
  await d.phone.change('POST', `/records/${dana.id}/undo`, { rev: dana.rev });
  const back = filled((await x.row('Dana Reed')).data);
  assert.deepEqual(back, {
    ...{ firm: 'Firm Partners', contact: 'Dana Reed', stage: 'meeting', last_contact: today },
    ...{ next_step: 'send us the link to the data room', next_step_due: soon },
  });

  // -- Friday: by code alone.
  const before = d.script.seen.length;
  await d.phone.change('POST', `/automations/${BOT}/investors-on-friday/run`);
  await until('the list is there', () => x.states('investors-on-friday').includes('done'), 60_000);
  const cards = d
    .rows("SELECT body FROM cards WHERE kind = 'table'")
    .map((c) => JSON.parse(String(c['body'])) as TableCard);
  assert.deepEqual(
    cards.map((c) => c.rows.map((r) => r.slice(0, 3))),
    [
      [
        ['Overdue', 'Cole Invest', 'Ed Cole'],
        ['No contact in 14 days', 'Elm Fund', 'Pat Elm'],
        ['Stage changed', 'Holt Ventures', 'Mia Holt'],
      ],
    ],
  );
  assert.equal(d.script.seen.length, before);

  // Nothing went out, and the run that has the tools never read a word of a mail.
  assert.deepEqual([x.mails.taken, x.mails.writes(), x.calendars.writes()], [[], [], []]);
  assert.deepEqual(d.rows('SELECT id FROM actions'), []);
  const heard = d.script.seen
    .filter((s) => !isAboutItem(s))
    .map(textOf)
    .join('\n');
  assert.doesNotMatch(heard, /data room|figures|commit|dana@|kim@/i);
});
