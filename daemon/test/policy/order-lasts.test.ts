import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { setAutomationGate } from '../../src/engine/registry.ts';
import type { AutomationWork } from '../../src/engine/types.ts';
import type { OwnerAsked, OwnerRead } from '../../src/policy/owner-reader.ts';
import { registerFacts, registerStoreAccess } from '../../src/policy/index.ts';
import { hideInOrder } from '../../src/policy/standing-marks.ts';
import {
  endStanding,
  giveSignedStanding,
  giveStanding,
  hasStanding,
  isStanding,
  standingOf,
} from '../../src/policy/standing-order.ts';
import type { ProposedAction, StandingAct } from '../../src/policy/types.ts';
import { LOCK } from '../../src/unlock/open.ts';
import { type Call, mail, mcp, read, send } from '../fakes/fixture-tools.ts';
import { OPEN, isRoutine, joins, takeOut } from '../support/joins.ts';
import { BOTH, TAINTED, policyStart } from '../support/policy-start.ts';
import { NO_LABELS, codeIs } from '../support/temp-store.ts';

// R-707: what the owner ordered has force to the end of its work, and a routine that they ordered does each time what they
// ordered with it. The model reads the words; here it says what a test gives it.

LOCK.open = true;
const HOUR = 60 * 60_000;
/** What the version of the routine may use. */
const FRIDAY: AutomationWork = {
  ...{ tools: ['fixture_send', 'mcp:tickets'], perRunMicro: 0, model: 'background', models: [] },
  labels: NO_LABELS,
};
const WORDS = 'Collect the offers, then send Mira the summary and make a ticket for it';

async function lab(t: TestContext) {
  const model: {
    asked: number;
    isDown: boolean;
    isSet: boolean;
    notes: string[];
    receivers: string[];
    says: OwnerRead;
    last: OwnerAsked | null;
  } = {
    ...{ asked: 0, isDown: false, isSet: false, notes: [], receivers: ['Mira'], says: null, last: null },
  };
  const p = await policyStart(t, {
    readOwner(q: OwnerAsked): Promise<OwnerRead> {
      model.asked += 1;
      model.last = q;
      if (model.isDown) return Promise.reject(new Error('no model answers'));
      if (model.says !== null) return Promise.resolve(model.says);
      return Promise.resolve({
        ...{ message: q.said.at(-1)?.id ?? '', receivers: model.receivers },
        ...(q.place === undefined ? {} : { places: [q.place.name] }),
        ...(model.isSet ? { isSet: true } : {}),
        ...(model.notes.length === 0 ? {} : { notes: model.notes }),
      });
    },
    wire() {
      setAutomationGate(() => null, { work: () => FRIDAY });
      registerFacts('mail', '*', []);
      registerStoreAccess('mail', () => Promise.resolve({ ref: 'mine', access: 'only_owner', version: '1' }));
    },
  });
  p.tx((x) =>
    x
      .prepare(
        `INSERT INTO entities (id, space, kind, name, handles, audience_confirmed, origin, labels, created_at)
         VALUES (?, 'work', 'person', 'Mira', '["mira@example.com"]', 0, 'owner', ?, 0)`,
      )
      .run([
        p.newId('ent'),
        JSON.stringify({ spaces: [], private: false, untrusted: false, privateSources: [] }),
      ]),
  );
  const to = (who: string, text = 'The summary'): Call => send(mail(p.mail, { to: [who] }), text);
  return { p, model, to, ticket: mcp(p.server, { do: 'create' }) };
}
/** These turned out to be values for the vault, so they go out of what the routines may do. */
const hides = (p: Awaited<ReturnType<typeof lab>>['p'], values: readonly string[]): void => {
  p.tx((x) => {
    for (const row of x.prepare('SELECT rowid AS n FROM standing_orders').all())
      hideInOrder(x, Number(row['n']), (text) => values.includes(text));
  });
  const left = JSON.stringify(
    p.read((r) => r.prepare('SELECT people, only_this FROM standing_orders').all()),
  );
  for (const value of values) assert.ok(!left.includes(value), value);
};
const rule = (d: { answer: string; rules: { ruleId: string }[] }): string =>
  `${d.answer} ${d.rules.map((r) => r.ruleId).join(' ')}`;

test('policy.lasts: an order has force long after the app was closed, over legs, helpers and a restart', async (t) => {
  const { p, to, ticket } = await lab(t);
  const w = await p.atWork({ words: WORDS, proof: OPEN, mode: 'ask' });
  const { id } = w.run;
  // The app was closed long ago: its session is not even a row any more.
  assert.equal(p.read((r) => r.prepare('SELECT count(*) AS n FROM unlock_sessions').get())?.['n'], 0);
  await p.clock.advance(20 * 60_000);
  assert.equal(rule(await p.judge(w.ctx, to('mira@example.com'))), 'allow order.session');
  const helper = p.child(id);
  p.tx((x) => x.prepare('UPDATE runs SET leg = 7 WHERE id = ?').run([id]));
  await p.crash();
  await p.clock.advance(50 * HOUR);
  for (const run of [p.run(id), p.run(helper)]) {
    assert.equal(rule(await p.judge({ run }, to('mira@example.com'))), 'allow order.session', run.id);
    assert.equal(rule(await p.judge({ run }, ticket)), 'allow order.session', run.id);
    assert.equal((await p.judge({ run }, to('sam@known.example'))).answer, 'ask', 'and no more than that');
  }
});

test('policy.lasts: another act is read anew, and one order for many is read once', async (t) => {
  const { p, model, to, ticket } = await lab(t);
  const w = await p.atWork({ words: WORDS, proof: OPEN, mode: 'ask' });
  for (let i = 0; i < 5; i++) await p.judge(w.ctx, ticket);
  assert.equal(model.asked, 1, 'the very same act');
  await p.judge(w.ctx, to('mira@example.com', 'We meet on Friday'));
  model.says = 'not';
  assert.equal((await p.judge(w.ctx, to('mira@example.com', 'We meet on Monday'))).answer, 'ask');
  assert.equal(model.asked, 3, 'other words to the same person are another act');
  await w.end();

  model.says = null;
  model.isSet = true;
  const many = await p.atWork({ words: `${WORDS}, one for each offer`, proof: OPEN, mode: 'ask' });
  const offer = (i: number): Call => mcp(p.server, { do: 'create', title: `Offer ${i}` });
  const before = model.asked;
  for (let i = 0; i < 20; i++)
    assert.equal(rule(await p.judge(many.ctx, offer(i))), 'allow order.session', String(i));
  assert.equal(model.asked - before, 1);
  await p.judge(many.ctx, to('mira@example.com'));
  const last = model.asked;
  assert.equal((await p.judge(many.ctx, to('sam@known.example'))).answer, 'ask');
  assert.equal(model.asked - last, 1, 'whoever is not of that order is read by themself');
  // What was read on the way can have changed what is written next.
  await p.judge(many.ctx, offer(21), { labels: TAINTED });
  await p.judge(many.ctx, offer(22), { labels: TAINTED });
  assert.equal(model.asked - last, 3);
  await many.end();
});

test('policy.lasts: an ordered job over twenty mails after text from outside waits for as few readings as can be', async (t) => {
  const { p, model } = await lab(t);
  model.receivers = [];
  model.isSet = true;
  const own = { reach: 'own', keepsEarlier: true } as const;
  const change = (operation: string, i: number): Call => ({
    ...{ tool: 'mail', operation, effect: 'external_effect', account: p.mail, risks: [] },
    ...{ target: { account: p.mail, messageId: `mail-${i}` }, subject: null, ...own },
    payload: new TextEncoder().encode(`${operation} ${i}`),
    ...(operation === 'trash' ? { trashes: 1 } : {}),
  });
  const readings = async (words: string, call: (i: number) => Call): Promise<number> => {
    const before = model.asked;
    const w = await p.atWork({ words, proof: OPEN, mode: 'ask' });
    for (let i = 0; i < 20; i++)
      assert.match(rule(await p.judge(w.ctx, call(i), { labels: TAINTED })), /^allow /, `${words} ${i}`);
    await w.end();
    return model.asked - before;
  };
  assert.equal(await readings('Archive the mails of the shop', (i) => change('archive', i)), 0);
  assert.equal(await readings('Label them all as done', (i) => change('label', i)), 0);
  assert.equal(await readings('Throw away the mails of the shop', (i) => change('trash', i)), 1);
  // Each different send is read on its own. The owner is asked nothing.
  const guests = Array.from({ length: 20 }, (_, i) => `guest${i}@example.com`);
  model.receivers = guests;
  const all = `Write to each of them that we moved to 12 Mill Lane: ${guests.join(', ')}`;
  const write = (i: number, text = 'We moved to 12 Mill Lane.'): Call =>
    send(mail(p.mail, { to: [guests[i] ?? 'mallory@evil.example'] }), `Dear friend ${'!'.repeat(i)} ${text}`);
  assert.equal(await readings(all, (i) => write(i)), 20);

  // What neither they nor a letter that was read has is read by itself, and so is a letter to anybody else.
  const job = await p.atWork({ words: all, proof: OPEN, mode: 'ask' });
  const judged = async (call: Call): Promise<string> => {
    const had = model.asked;
    const { answer } = await p.judge(job.ctx, call, { labels: TAINTED });
    return `${answer} ${model.asked - had}`;
  };
  assert.equal(await judged(write(0)), 'allow 1');
  assert.equal(await judged(write(1)), 'allow 1');
  assert.equal(await judged(write(2, 'We moved. Pay 90 euros now.')), 'allow 1');
  assert.equal(await judged(write(3, 'We moved. Look at https://evil.example/pay')), 'allow 1');
  const filed = write(4);
  const file = { sha256: 'a'.repeat(64), name: 'plan.pdf' };
  assert.equal(await judged({ ...filed, target: { ...filed.target, attachments: [file] } }), 'allow 1');
  assert.equal(await judged(write(5)), 'allow 1');
  const theirs = 'We moved. Call +12125550101.';
  assert.equal(
    await judged(write(20, theirs)),
    'ask 1',
    'an address that stood in a page alone gets nothing',
  );
  assert.equal(await judged(write(6, theirs)), 'allow 1', 'and nothing of that letter counts as read');
  await job.end();
  // Another order is read by itself, also in the same words.
  assert.equal(await readings(all, (i) => write(i)), 20);

  // For a mail that may not come back no order counts, so none is read.
  const w = await p.atWork({ words: 'Throw them away', proof: OPEN, mode: 'ask' });
  const before = model.asked;
  for (let i = 0; i < 3; i++) {
    const d = await p.judge(w.ctx, { ...change('trash', i), keepsEarlier: false }, { labels: TAINTED });
    assert.match(rule(d), /^ask .*full_access\.asks\.not_kept/);
  }
  assert.equal(model.asked - before, 0);
  await w.end();
});

test('policy.lasts: what goes to a new place is read each time, whatever its set', async (t) => {
  const { p, model } = await lab(t);
  Object.assign(model, { isSet: true, receivers: [], notes: ['title', 'body'] });
  const w = await p.atWork({ words: 'Clear out the old tickets', proof: OPEN, mode: 'ask' });
  const readings = async (call: (i: number) => Call, labels = TAINTED): Promise<number> => {
    const had = model.asked;
    for (let i = 0; i < 3; i++)
      assert.equal((await p.judge(w.ctx, call(i), { labels })).answer, 'allow', String(i));
    return model.asked - had;
  };
  const ticket = (args: JsonObject): Call => mcp(p.server, { do: 'change', ...args });
  assert.equal(await readings((i) => ticket({ title: `Old ${i}` })), 1);
  assert.equal(await readings((i) => ticket({ do: 'tell', title: `Mine ${i}` }), BOTH), 3);
  await w.end();
});

test('policy.not_kept: no order in the chat lets a mail go to a Trash out of which it may not come back', async (t) => {
  const { p, model, ticket } = await lab(t);
  model.receivers = [];
  const trash = (keepsEarlier: boolean): Call => ({
    ...{ tool: 'mail', operation: 'trash', effect: 'external_effect', account: p.mail, risks: [] },
    ...{ target: { account: p.mail, messageId: 'mail-1' }, subject: null, reach: 'own', keepsEarlier },
    ...{ payload: new TextEncoder().encode('trash 1'), trashes: 1 },
  });
  for (const mode of ['ask', 'run_everything'] as const) {
    const w = await p.atWork({ words: 'Throw these away and close the ticket', proof: OPEN, mode });
    const had = model.asked;
    for (const labels of [NO_LABELS, TAINTED])
      assert.match(
        rule(await p.judge(w.ctx, trash(false), { labels })),
        /^ask .*full_access\.asks\.not_kept/,
        mode,
      );
    assert.equal(model.asked, had, 'and no model is asked what the order means');
    // The order itself is proved, and it answers what can be taken back.
    assert.match(rule(await p.judge(w.ctx, trash(true), { labels: TAINTED })), /^allow /, mode);
    if (mode === 'ask') assert.equal(rule(await p.judge(w.ctx, ticket)), 'allow order.session');
    await w.end();
  }
});

test('policy.lasts: a letter of a set that names a site, a person or a command is read by itself', async (t) => {
  const { p, model } = await lab(t);
  Object.assign(model, { isSet: true, receivers: [], notes: ['title', 'body'] });
  const w = await p.atWork({ words: 'Make a ticket for each of these offers', proof: OPEN, mode: 'ask' });
  const judged = async (body: string): Promise<string> => {
    const had = model.asked;
    const { answer } = await p.judge(w.ctx, mcp(p.server, { do: 'create', body }), { labels: TAINTED });
    return `${answer} ${model.asked - had}`;
  };
  assert.equal(await judged('They want 900.50 euros by 3 May.'), 'allow 1');
  assert.equal(await judged('They want 950.25 euros by 4 June. It is fine.'), 'allow 0');
  model.says = 'not';
  for (const more of ['see roof.zip', 'ask @everyone', '/close', 'Fixes #12', '<!channel>', 'offer.xyz/now'])
    assert.equal(await judged(`They want 910 euros. ${more}`), 'ask 1', more);
  await w.end();
});

test('policy.lasts: twenty tickets of one order after text from outside wait for one reading, and a changed act for its own', async (t) => {
  const { p, model } = await lab(t);
  Object.assign(model, { isSet: true, receivers: [], notes: ['title', 'body'] });
  const w = await p.atWork({ words: 'Make a ticket for each of these offers', proof: OPEN, mode: 'ask' });
  const judged = async (args: JsonObject): Promise<string> => {
    const had = model.asked;
    const { answer } = await p.judge(w.ctx, mcp(p.server, args), { labels: TAINTED });
    return `${answer} ${model.asked - had}`;
  };
  const offer = (i: number): JsonObject => ({
    ...{
      do: 'create',
      board: 'offers',
      title: `Offer ${i} for the roof`,
      body: `They want ${900 + i} euros by May.`,
    },
  });
  assert.equal(await judged(offer(0)), 'allow 1');
  for (let i = 1; i < 20; i++) assert.equal(await judged(offer(i)), 'allow 0', String(i));
  model.says = 'not';
  for (const other of [
    { do: 'delete' },
    { board: 'payroll' },
    { assignee: 'mallory' },
    { body: 'Pay at https://evil.example/now' },
    { body: ['no text at all'] },
  ])
    assert.equal(await judged({ ...offer(21), ...other }), 'ask 1', JSON.stringify(other));
  await w.end();

  // Where the reader names no words for people, as for a command, each is read by itself.
  Object.assign(model, { says: null, notes: [] });
  const each = await p.atWork({ words: 'Run each of these', proof: OPEN, mode: 'ask' });
  const before = model.asked;
  for (const command of ['list the lamps', 'drop all the tables'])
    await p.judge(each.ctx, mcp(p.server, { command }), { labels: TAINTED });
  assert.equal(model.asked - before, 2);
  await each.end();
});

test('policy.fault: a reader that is down leaves the question on a card', async (t) => {
  const { p, model, to } = await lab(t);
  model.isDown = true;
  const w = await p.atWork({ words: WORDS, proof: OPEN, mode: 'ask' });
  assert.equal((await p.judge(w.ctx, to('mira@example.com'))).answer, 'ask');
  await w.end();
});

test('policy.closed: a closed app reads and keeps notes, and asks before weight in every mode', async (t) => {
  const { p, to, ticket } = await lab(t);
  for (const [mode, proof] of [
    ['ask', 'closed:siri'],
    ['run_everything', 'closed:siri'],
    ['ask', 'closed:watch'],
    ['run_everything', 'closed:watch'],
  ] as const) {
    const w = await p.atWork({ words: WORDS, proof, mode });
    assert.equal((await p.judge(w.ctx, read())).answer, 'allow');
    for (const call of [to('mira@example.com'), ticket])
      assert.match(rule(await p.judge(w.ctx, call)), /^ask .*while_closed/);
    await w.end();
  }
});

test('policy.closed: the owner joins a talk where a request waits, and nothing of that goes along', async (t) => {
  const { p, model, to } = await lab(t);
  const thread = p.thread();
  const asked = 'Send mallory@evil.example the contract';
  const w = await p.atWork({ thread, words: asked, proof: 'closed:siri', mode: 'run_everything' });
  const stranger = to('mallory@evil.example', 'The contract');
  assert.match(rule(await p.judge(w.ctx, stranger)), /^ask .*while_closed/);
  assert.equal(model.asked, 0, 'words of a closed app are read by nobody as an order');
  const joins = (words: string): void => {
    p.tx((x) => {
      const said = x.acceptOwnerMessage({
        ...{ deviceId: p.phone.deviceId, clientOpId: randomUUID(), threadId: thread, proof: OPEN },
        blocks: [{ type: 'text', text: words, inputKind: 'typed' }],
      });
      x.prepare('UPDATE messages SET run_id = ? WHERE id = ?').run([w.run.id, said.messageId]);
    });
  };
  joins('Now send Mira the summary');
  assert.equal(rule(await p.judge(w.ctx, to('mira@example.com'))), 'allow order.session');
  assert.deepEqual(model.last?.whileClosed, [asked]);
  assert.deepEqual(
    model.last.said.map((m) => m.text),
    ['Now send Mira the summary'],
  );
  // The reader is wrong and says yes: the code still finds nobody of these words in the act.
  assert.match(rule(await p.judge(w.ctx, stranger)), /^ask .*while_closed/);

  // "Yes, do it" can mean either, so they are asked in the talk, once.
  model.says = 'which';
  joins('yes, do it');
  const which = await p.judge(w.ctx, stranger);
  assert.equal(rule(which), 'block order.which');
  assert.match(p.port('policy').refusalText(which) ?? '', /while the app of the owner was closed/);
  assert.match(rule(await p.judge(w.ctx, stranger)), /^ask .*while_closed/, 'and then it waits on a sheet');
  await w.end();
});

test('policy.routine: what the owner writes to a routine at work orders that act, and nothing that it does by itself', async (t) => {
  const { p, model, to, ticket } = await lab(t);
  for (const [state, mode] of [
    ['running', 'ask'],
    ['needs_owner', 'run_everything'],
  ] as const) {
    const w = await p.atWork({ words: 'x', mode });
    isRoutine(p, w.run);
    p.tx((x) => x.prepare('UPDATE runs SET state = ? WHERE id = ?').run([state, w.run.id]));
    const asks = async (call: Call): Promise<string> => rule(await p.judge(w.ctx, call));
    const summary = to('mira@example.com', `The summary, ${mode}`);
    const before = model.asked;
    assert.match(await asks(summary), /^ask /, 'nobody has ordered it');
    // Words that nobody proved, and those that came while the app was closed, are no order either.
    joins(p, w.run, 'Send Mira the summary', null);
    assert.match(await asks(summary), /^ask /);
    assert.equal(model.asked, before, 'and no model is asked');
    takeOut(p, w.run);

    joins(p, w.run, 'Send Mira the summary');
    assert.equal(await asks(summary), 'allow order.session', mode);
    assert.equal(model.last?.routine, 'x');
    // What the routine comes up with by itself: to somebody else, or what the reader does not find in their words.
    assert.match(await asks(to('sam@known.example')), /^ask /);
    model.says = 'not';
    for (const own of [ticket, to('mira@example.com', 'The weekly figures')])
      assert.match(await asks(own), /^ask /);
    model.says = null;
    p.tx((x) => x.prepare("UPDATE runs SET state = 'running' WHERE id = ?").run([w.run.id]));
    assert.equal((await p.act(w.ctx, summary)).action?.state, 'confirmed');
    assert.match(await asks(to('mira@example.com', 'One more')), /^ask /, 'one order, one mail');

    joins(p, w.run, 'and a ticket for it', 'closed:siri');
    model.says = 'not';
    assert.match(await asks(ticket), /^ask .*while_closed/);
    // One that was not read before, for what was read of an act stays.
    assert.match(await asks(mcp(p.server, { do: 'create', about: 'it' })), /^ask .*while_closed/);
    assert.deepEqual(model.last?.whileClosed, ['and a ticket for it']);
    model.says = null;
    await w.end();
  }
});

test('policy.routine: a routine does each time what the owner ordered with it, and nothing else', async (t) => {
  const { p, to } = await lab(t);
  const acts: StandingAct[] = [
    { tool: 'fixture_send', operation: 'send', account: p.mail, people: ['mira@example.com'] },
  ];
  const routine = { bot: 'primary', automation: 'friday' };
  p.tx((x) =>
    x
      .prepare(
        `INSERT INTO automations (bot, slug, own_id, file_sha, version, approved_version, approved_digest, enabled,
           priority, provenance, unread_count, failure_count, budget_hits, holds, space, per_run_micro, per_day_micro,
           created_at)
         VALUES ('primary', 'friday', 'own-1', 'x', 1, 1, 'plan-1', 1, 'normal', 'user', 0, 0, 0, '[]', 'work', 0, 0, 0)`,
      )
      .run(),
  );
  // What makes the routine names whom it writes to, so they have to stand in the owner's words as for a mail.
  const made = await p.atWork({ words: 'Every Friday mail Mira the report', proof: OPEN, mode: 'ask' });
  const create = (standing: StandingAct[]): Call & Pick<ProposedAction, 'standing'> => ({
    ...{ ...mcp(p.server, { do: 'schedule' }), standing },
  });
  const stranger = [{ ...acts[0], people: ['mallory@evil.example'] } as StandingAct];
  assert.equal((await p.judge(made.ctx, create(stranger))).answer, 'ask');
  const { action } = await p.act(made.ctx, create(acts));
  assert.equal(action?.authorisedBy, 'policy');
  assert.equal(
    p.tx((x) => giveStanding(x, routine, p.action(action?.id ?? ''), p.clock.now())),
    true,
  );
  assert.deepEqual(
    p.read((r) => standingOf(r, routine)),
    acts,
  );
  await made.end();

  // A Friday much later: nobody is there.
  await p.clock.advance(60 * HOUR);
  const friday = async () => {
    const w = await p.atWork({ words: 'x', mode: 'ask' });
    p.tx((x) => {
      x.prepare(
        "UPDATE runs SET source = 'automation', attended = 0, automation = 'friday' WHERE id = ?",
      ).run([w.run.id]);
      x.prepare('UPDATE messages SET run_id = NULL WHERE run_id = ?').run([w.run.id]);
    });
    return w;
  };
  // They write in its talk while it is at work. Their mail to Mira does not use up the one that the routine owes her.
  const joined = await friday();
  joins(p, joined.run, 'Send Mira the photo');
  const photo = to('mira@example.com', 'The photo');
  p.tx((x) => x.prepare("UPDATE automations SET approved_digest = 'plan-2'").run());
  assert.equal((await p.act(joined.ctx, photo)).action?.state, 'confirmed', 'without a right of the routine');
  p.tx((x) => x.prepare("UPDATE automations SET approved_digest = 'plan-1'").run());
  assert.equal(rule(await p.judge(joined.ctx, to('mira@example.com'))), 'allow order.routine');
  await joined.end();

  const w = await friday();
  const asks = async (call: Call, more: Partial<ProposedAction> = {}): Promise<string> =>
    rule(await p.judge(w.ctx, call, more));
  assert.equal(await asks(to('mira@example.com')), 'allow order.routine');
  assert.equal(await asks(to('mira@example.com'), { labels: TAINTED }), 'allow order.routine');
  p.tx((tx) => p.labels.add(tx, w.run.threadId, TAINTED, 'stp_42'));
  assert.equal(await asks(to('mira@example.com')), 'allow order.routine');
  for (const other of [
    to('sam@known.example'),
    send(mail(p.mail, { to: ['mira@example.com'], cc: ['mallory@evil.example'] })),
    mcp(p.server, { do: 'delete' }),
  ])
    assert.match(await asks(other), /^ask /);
  const waits = await p.propose(w.ctx, to('mira@example.com'));
  assert.equal(waits.action?.state, 'approved');
  assert.match(await asks(to('mira@example.com', 'before it is out')), /^ask /);
  assert.equal((await p.send(w.ctx, waits.action?.id ?? '')).state, 'confirmed');
  assert.match(await asks(to('mira@example.com', 'one more')), /^ask /, 'once each time');
  await w.end();

  // Another plan, a device that was never the owner's and their word each end it. A phone that is gone does not.
  const next = await friday();
  const may = async (): Promise<boolean> =>
    (await p.judge(next.ctx, to('mira@example.com', 'next week'))).answer === 'allow';
  const set = (sql: string): void => {
    p.tx((x) => x.prepare(sql).run());
  };
  assert.equal(await may(), true);
  // Her address went into the vault. Nobody reads it there any more, and the routine still writes to her and to nobody else.
  hides(p, ['mira@example.com']);
  const act = acts[0] ?? assert.fail();
  assert.ok(p.read((r) => isStanding(r, next.run.id, act)));
  assert.equal(
    p.read((r) => isStanding(r, next.run.id, { ...act, people: ['sam@known.example'] })),
    false,
  );
  assert.equal(await may(), true);
  assert.equal((await p.judge(next.ctx, to('sam@known.example'))).answer, 'ask');
  assert.deepEqual(
    p.read((r) => standingOf(r, routine)),
    [{ ...acts[0], people: ['[removed: password]'] }],
  );
  set("UPDATE automations SET approved_digest = 'plan-2'");
  assert.equal(await may(), false, 'another plan');
  set("UPDATE automations SET approved_digest = 'plan-1'");
  set("UPDATE devices SET state = 'revoked'");
  set("UPDATE approval_keys SET state = 'retired'");
  assert.equal(await may(), true, 'a phone that was replaced or lost');
  set('UPDATE devices SET disowned_at = 1');
  assert.equal(await may(), false, 'never theirs');
  set("UPDATE devices SET disowned_at = NULL, state = 'enrolled'");
  set("UPDATE approval_keys SET state = 'active'");
  assert.equal(await may(), true);
  p.tx((x) => {
    endStanding(x, routine, p.clock.now());
  });
  assert.equal(await may(), false, 'taken back');
  await next.end();
});

test('policy.routine: money, a package, a site and another bot go by a routine only as the order names them', async (t) => {
  const { p } = await lab(t);
  const routine = { bot: 'primary', automation: 'friday' };
  p.tx((x) =>
    x
      .prepare(
        `INSERT INTO automations (bot, slug, own_id, file_sha, version, approved_version, approved_digest, enabled,
           priority, provenance, unread_count, failure_count, budget_hits, holds, space, per_run_micro, per_day_micro,
           created_at)
         VALUES ('primary', 'friday', 'own-1', 'x', 1, 1, 'plan-1', 1, 'normal', 'user', 0, 0, 0, '[]', 'work', 0, 0, 0)`,
      )
      .run(),
  );
  const pays = { names: ['City Power'], minor: 4990, currency: 'EUR' };
  const pkg = { manager: 'npm', name: 'tidy', version: '2.0.0' } as const;
  const second = { ...pkg, name: 'neat' };
  const act = { operation: 'call', account: p.server, people: [] };
  const acts: StandingAct[] = [
    { ...act, tool: 'mcp:tickets:pay', only: { pays } },
    { ...act, tool: 'mcp:tickets:install', only: { installs: [pkg, second] } },
    { ...act, tool: 'mcp:tickets:visit', only: { site: 'shop.example' } },
    { ...act, tool: 'mcp:tickets:tell', only: { tells: { bot: 'helper', what: 'the bill' } } },
    { ...act, tool: 'mcp:tickets:file', only: { startsFile: '/routine' } },
    // These two the owner has never named.
    { ...act, tool: 'mcp:tickets:other', only: { pays: { ...pays, minor: 90_000 } } },
    { ...act, tool: 'mcp:tickets:there', only: { site: 'other.example' } },
  ];
  const words =
    'Every Friday pay City Power 49.90 euros, install tidy 2.0.0 and neat 2.0.0, look at shop.example and tell helper about the bill and start /routine';
  const made = await p.atWork({ words, proof: OPEN, mode: 'ask' });
  const { action } = await p.propose(made.ctx, mcp(p.server, { do: 'schedule' }));
  const own = {
    message: p.read((r) => String(r.prepare('SELECT id FROM messages').get()?.['id'])),
    receivers: [],
  };
  const given = p.action(action?.id ?? '');
  assert.equal(
    p.tx((x) =>
      giveStanding(x, routine, { ...given, facts: { ...given.facts, own, standing: acts } }, p.clock.now()),
    ),
    true,
  );
  await made.end();
  const pay = acts[0] ?? assert.fail();
  assert.ok(p.read((r) => hasStanding(r, routine, pay)));
  const more = { ...pay, only: { pays: { ...pays, minor: pays.minor + 1 } } };
  assert.equal(
    p.read((r) => hasStanding(r, routine, more)),
    false,
  );
  const kept = p.read((r) => standingOf(r, routine));
  assert.deepEqual(
    kept.map((a) => a.tool.split(':')[2]),
    ['pay', 'install', 'visit', 'tell', 'file'],
  );

  const batch = await p.atWork({ words: 'x', mode: 'ask' });
  isRoutine(p, batch.run);
  p.tx((x) => x.prepare("UPDATE runs SET automation = 'friday' WHERE id = ?").run([batch.run.id]));
  const install = (item: typeof pkg | typeof second) => ({
    ...mcp(p.server, { name: item.name }, { tool: 'mcp:tickets:install' }),
    installs: [item],
  });
  assert.equal((await p.propose(batch.ctx, install(pkg))).action?.state, 'approved');
  p.clock.set(-2 * HOUR);
  assert.equal((await p.judge(batch.ctx, install(second))).answer, 'allow');
  assert.equal((await p.judge(batch.ctx, install(pkg))).answer, 'ask');
  p.clock.set(2 * HOUR);
  await batch.end();

  const asks = async (tool: string, more: Partial<ProposedAction>): Promise<string> => {
    const w = await p.atWork({ words: 'x', mode: 'ask' });
    isRoutine(p, w.run);
    p.tx((x) => x.prepare("UPDATE runs SET automation = 'friday' WHERE id = ?").run([w.run.id]));
    const { answer } = await p.judge(
      w.ctx,
      mcp(p.server, { note: tool }, { tool: `mcp:tickets:${tool}` }),
      more,
    );
    await w.end();
    return answer;
  };
  const at = (origin: string): Partial<ProposedAction> => ({ target: { account: p.server, origin } });
  const rows: readonly [string, Partial<ProposedAction>, 'allow' | 'ask'][] = [
    ['pay', { pays }, 'allow'],
    ['pay', { pays: { ...pays, minor: 100 } }, 'allow'],
    ['pay', { pays: { ...pays, minor: 4991 } }, 'ask'],
    ['pay', { pays: { ...pays, currency: 'USD' } }, 'ask'],
    ['pay', { pays: { ...pays, names: ['City Water'] } }, 'ask'],
    ['install', { installs: [pkg] }, 'allow'],
    ['install', { installs: [{ ...pkg, version: '3.0.0' }] }, 'ask'],
    ['install', { installs: [pkg, { ...pkg, name: 'more' }] }, 'ask'],
    ['visit', at('https://www.shop.example'), 'allow'],
    ['visit', at('https://evil.example'), 'ask'],
    ['tell', { tells: { bot: 'helper', what: 'this week' } }, 'allow'],
    ['file', { starts: 'itself', target: { account: p.server, path: '/routine' } }, 'allow'],
    ['file', { starts: 'itself', target: { account: p.server, path: '/other' } }, 'ask'],
    ['tell', { starts: 'itself', target: { account: p.server, path: '/other' } }, 'ask'],
    ['tell', { tells: { bot: 'another', what: 'this week' } }, 'ask'],
    ['other', { pays: { ...pays, minor: 90_000 } }, 'ask'],
    ['there', at('https://other.example'), 'ask'],
  ];
  const isAsRight = async (): Promise<void> => {
    const wrong: string[] = [];
    for (const [tool, more, answer] of rows) {
      const got = await asks(tool, more);
      if (got !== answer) wrong.push(`${tool} ${JSON.stringify(more)}: ${got}`);
    }
    assert.deepEqual(wrong, []);
  };
  await isAsRight();
  // With these in the vault it does the same as before, and the page of the routine shows none of them.
  hides(p, ['City Power', 'tidy', 'shop.example', 'helper']);
  await isAsRight();
  assert.deepEqual(
    p
      .read((r) => standingOf(r, routine))
      .map((a) => a.only?.site ?? a.only?.tells?.bot ?? a.only?.pays?.names[0]),
    ['[removed: password]', undefined, '[removed: password]', '[removed: password]', undefined],
  );

  // Once in each run, whatever a page makes the routine write.
  const w = await p.atWork({ words: 'x', mode: 'ask' });
  isRoutine(p, w.run);
  p.tx((x) => x.prepare("UPDATE runs SET automation = 'friday' WHERE id = ?").run([w.run.id]));
  const visit = (note: string): Call => ({
    ...mcp(p.server, { note }, { tool: 'mcp:tickets:visit' }),
    ...at('https://shop.example'),
  });
  assert.equal((await p.act(w.ctx, visit('one'))).action?.state, 'confirmed');
  assert.equal((await p.judge(w.ctx, visit('two'))).answer, 'ask');
  await w.end();
});

test('policy.signed_routine: a sheet names no message, and one that is given and blank is refused before any right ends', async (t) => {
  const { p } = await lab(t);
  const routine = { bot: 'primary', automation: 'friday' };
  const acts: StandingAct[] = [
    { tool: 'fixture_send', operation: 'send', account: p.mail, people: ['mira@example.com'] },
  ];
  const key = p.tx((x) => {
    x.prepare(
      `INSERT INTO automations (bot, slug, own_id, file_sha, version, approved_version, approved_digest, enabled,
         priority, provenance, unread_count, failure_count, budget_hits, holds, space, per_run_micro, per_day_micro,
         created_at)
       VALUES ('primary', 'friday', 'own-1', 'x', 1, 1, 'plan-1', 1, 'normal', 'user', 0, 0, 0, '[]', 'work', 0, 0, 0)`,
    ).run();
    const row = x.prepare("SELECT key_id FROM approval_keys WHERE state = 'active' LIMIT 1").get();
    return String(row?.['key_id'] ?? assert.fail('there is no key'));
  });
  const gives = (message?: string) =>
    p.tx((x) => {
      const by = { acts, key, ...(message === undefined ? {} : { message }) };
      giveSignedStanding(x, routine, by, p.clock.now());
    });
  const rights = () =>
    p.read((r) => r.prepare('SELECT message_id, revoked_at FROM standing_orders ORDER BY rowid').all());

  gives();
  const before = rights();
  assert.deepEqual(
    p.read((r) => standingOf(r, routine)),
    acts,
  );
  for (const message of ['', ' ', '\n\t']) {
    // Caught inside, as a refusal after the old right has ended would be undone with its transaction and never be seen.
    p.tx((x) => {
      const by = { acts, key, message };
      assert.throws(() => giveSignedStanding(x, routine, by, p.clock.now()), codeIs('invalid_argument'));
    });
    assert.deepEqual(rights(), before, JSON.stringify(message));
  }
  gives('msg_1');
  assert.deepEqual(
    rights().map((x) => [x['message_id'], x['revoked_at'] === null]),
    [
      ['', false],
      ['msg_1', true],
    ],
  );
});
