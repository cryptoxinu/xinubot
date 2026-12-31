import assert from 'node:assert/strict';
import { test } from 'node:test';
import { standingOf } from '../../src/policy/standing-order.ts';
import { TEXT_WORK } from '../../src/policy/text-work.ts';
import {
  actWords,
  actsView,
  checkActs,
  newActs,
  standingIn,
  withAccounts,
} from '../../src/scheduler/acts.ts';
import { type Act, type Automation, automationText, readAutomation } from '../../src/scheduler/automation.ts';
import { LOCK } from '../../src/unlock/open.ts';
import { WHY, automation, every } from '../support/automations.ts';
import { onEnd } from '../support/on-end.ts';
import { type SchedulerLab, id, schedulerLab } from '../support/scheduler-lab.ts';
import { NO_LABELS, codeIs } from '../support/temp-store.ts';

// R-707: a routine names what it does to others each time. Whoever orders or signs it gives the right to exactly that.

LOCK.open = true;
const SEND: Act = { tool: 'draft_message', operation: 'send', to: ['mira@example.com'] };
const ANSWERS: Act = { tool: 'calendar', operation: 'respond' };
const friday = (acts: Act[] | undefined, o: Partial<Automation> = {}): Automation =>
  automation({
    ...{ slug: 'friday', name: 'Friday report', prompt: 'Write the report.', why: WHY },
    ...{ tools: ['draft_message', 'calendar'], delivery: { space: 'work', notify: 'push' } },
    ...(acts === undefined ? {} : { acts }),
    ...o,
  });
const FRIDAY = { bot: 'primary', automation: 'friday' };
const rights = (lab: SchedulerLab): string[] =>
  lab.b.read((r) => standingOf(r, FRIDAY)).map((x) => `${x.operation} ${x.people.join(' ')}`);
/** Saved, and signed on its sheet as an app does it. */
async function signs(lab: SchedulerLab, a: Automation): Promise<void> {
  const { ref } = lab.propose(a);
  await lab.b.signedRoute(
    'POST /automations/enable',
    { kind: 'automation', items: [ref], purpose: 'enable' } as never,
    { beside: { clientOpId: `op-${String(ref.version)}` } },
  );
}

test('acts.sheet: the signature on a sheet that names an act gives the right to it, and another version takes it away', async (t) => {
  const lab = await schedulerLab(t);
  const acts = [{ ...SEND, account: lab.b.mail }];
  const { ref } = lab.propose(friday(acts));
  assert.deepEqual(rights(lab), [], 'a version that waits gives none');
  assert.match(
    lab.b.read((r) => lab.versions.sheetText(r, friday(acts), 'primary', ref.version)),
    /Each time, without asking you: Write to mira@example\.com from mail/,
  );
  await signs(lab, friday(acts));
  assert.deepEqual(rights(lab), ['send mira@example.com']);
  const seen = lab.b.read((r) => actsView(r, id('friday'), { acts }));
  assert.deepEqual(seen, [{ words: 'Write to mira@example.com from mail', asks: false }]);

  // What it may do already is no new question, and one more person is.
  const more = { ...SEND, account: lab.b.mail, to: ['mira@example.com', 'sam@known.example'] };
  assert.deepEqual(
    lab.b.read((r) => newActs(r, id('friday'), { acts: [...acts, more] })).map((x) => x.people),
    [more.to],
  );
  await signs(lab, friday(undefined, { prompt: 'Write the report for me alone.' }));
  assert.deepEqual(rights(lab), []);
});

test('acts.back: the owner takes the right back, and the routine goes on and asks', async (t) => {
  const lab = await schedulerLab(t);
  const acts = [{ ...SEND, account: lab.b.mail }];
  await signs(lab, friday(acts));
  lab.b.tx((x) => {
    lab.versions.askFirst(x, id('friday'));
  });
  assert.deepEqual(rights(lab), []);
  assert.equal(lab.stored('friday').enabled, true);
  assert.equal(lab.b.read((r) => actsView(r, id('friday'), { acts }))[0]?.asks, true);
});

test('acts.bot_change: a change of its bot that the owner signs keeps the right, and one that they did not sign does not', async (t) => {
  const lab = await schedulerLab(t);
  await signs(lab, friday([{ ...SEND, account: lab.b.mail }]));
  const [ref] = lab.versions.affected('primary', { tools: ['draft_message', 'calendar'], mode: 'ask' });
  assert.ok(ref !== undefined, 'the list of its tools is a part of what was signed');
  lab.b.tx((x) => {
    lab.versions.approve(x, [ref]);
  });
  assert.deepEqual(rights(lab), ['send mira@example.com']);
  lab.b.tx((x) =>
    x.prepare("UPDATE automations SET approved_digest = 'another' WHERE slug = 'friday'").run(),
  );
  assert.deepEqual(rights(lab), []);
});

test('acts.moves: at another time the routine keeps its right, and Undo does, too', async (t) => {
  const lab = await schedulerLab(t);
  const { b } = lab;
  const now = friday([{ ...SEND, account: b.mail }]);
  await signs(lab, now);
  const w = await b.atWork({ mode: 'ask' });
  const from = { bot: 'primary', by: 'bot', labels: NO_LABELS, given: [], runId: w.run.id } as const;
  const later = { ...now, trigger: every('0 18 * * *') };
  assert.ok(b.read((r) => lab.versions.movesOnly(r, later, from)));
  const { digest } = b.tx((x) => lab.versions.move(x, later, from));
  assert.deepEqual(rights(lab), ['send mira@example.com']);
  b.tx((x) => {
    lab.versions.putBack(x, id('friday'), {
      ...{ digest, before: automationText(now), deviceId: b.phone.deviceId },
    });
  });
  assert.deepEqual(rights(lab), ['send mira@example.com']);
  const more = { ...now, acts: [{ ...SEND, account: b.mail, to: ['sam@known.example'] }] };
  assert.equal(
    b.read((r) => lab.versions.movesOnly(r, more, from)),
    false,
    'another person is another thing',
  );
  await w.end();
});

test('acts.text_time: another time for a routine that texts is another order, and what the owner signed stays', async (t) => {
  const lab = await schedulerLab(t);
  const { b } = lab;
  const isOpen = TEXT_WORK.open;
  TEXT_WORK.open = true;
  onEnd(t, () => {
    TEXT_WORK.open = isOpen;
  });
  const w = await b.atWork({ mode: 'ask' });
  const from = { bot: 'primary', by: 'bot', labels: NO_LABELS, given: [], runId: w.run.id } as const;
  const later = { trigger: every('0 18 * * *') };
  const mail = friday([{ ...SEND, account: b.mail }]);
  await signs(lab, mail);
  assert.ok(
    b.read((r) => lab.versions.movesOnly(r, { ...mail, ...later }, from)),
    'the same change of a routine that writes a mail',
  );
  const exact = 'Good morning';
  const terms: NonNullable<Act['text']>[] = [{ exact, days: 3 }, { exact, times: 3 }, { exact }];
  for (const text of terms) {
    const now = friday([{ ...SEND, to: ['+12125550101'], account: b.mail, text }]);
    await signs(lab, now);
    const before = lab.stored('friday');
    const moved = { ...now, ...later };
    assert.equal(
      b.read((r) => lab.versions.movesOnly(r, moved, from)),
      false,
      `the owner is asked: ${JSON.stringify(text)}`,
    );
    assert.equal(
      b.read((r) => lab.versions.free(r, moved, from)),
      false,
    );
    assert.deepEqual(lab.stored('friday'), before);
    assert.deepEqual(rights(lab), ['send +12125550101']);
  }
  await w.end();
});

test('acts.check: what could never fit an act of its runs is refused while the owner is there', async (t) => {
  const lab = await schedulerLab(t);
  const account = lab.b.mail;
  const wrong: [Act, string][] = [
    [{ ...SEND, tool: 'reminders', operation: 'create', account }, 'acts.tool'],
    [{ ...SEND, operation: 'draft', account }, 'acts.operation'],
    [{ ...SEND, to: ['Mira <mira@example.com>'], account }, 'acts.to'],
    [{ tool: 'draft_message', operation: 'send', account }, 'acts.to'],
    [SEND, 'acts.account'],
    [{ ...ANSWERS, to: ['mira@example.com'], account }, 'acts.to'],
  ];
  for (const [act, field] of wrong)
    assert.throws(
      () => {
        checkActs(friday([act]));
      },
      (e) =>
        codeIs('invalid_argument')(e) && (e as { details?: { field?: string } }).details?.field === field,
      field,
    );
  checkActs(friday([{ ...SEND, account }]));
  checkActs(friday([{ ...ANSWERS, account }]));
});

test('acts.account: the bot names the account as the owner does, or not at all where only one fits', async (t) => {
  const { b } = await schedulerLab(t);
  const found = (act: Act, space = 'work'): (string | undefined)[] =>
    b.read((r) => withAccounts(r, [act], space)).map((x) => x.account);
  assert.deepEqual(found(SEND), [b.mail]);
  assert.deepEqual(found({ ...SEND, account: 'Mail' }), [b.mail]);
  assert.deepEqual(found({ ...SEND, account: b.mail }), [b.mail]);
  assert.deepEqual(found({ ...SEND, to: ['C0123'] }), [b.slack]);
  assert.throws(() => found({ ...SEND, account: 'other' }), /name one of these: mail \(/);
  assert.throws(() => found(SEND, 'personal'), /it is connected first/);
  b.tx((x) =>
    x
      .prepare(
        `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
         SELECT 'acc_00000000000000000000SECOND', space, kind, 'second', state, paused, binding, generation, rev, config, created_at
         FROM accounts WHERE id = ?`,
      )
      .run([b.mail]),
  );
  assert.throws(() => found(SEND), /name one of these: .*second \(acc_0+SECOND\)/);
});

test('acts.terms: the signed version, the sheet and the policy name the same terms', async (t) => {
  const lab = await schedulerLab(t);
  const only = {
    site: 'shop.example',
    startsFile: '/routine',
    tells: { bot: 'helper', what: 'the bill' },
    pays: { names: ['City Power'], currency: 'EUR', minor: 4990 },
    installs: [{ manager: 'npm', name: 'tidy', version: '2.0.0' }],
  };
  const act = { tool: 'mcp:tickets:pay', operation: 'call', account: lab.b.mail, only };
  const a = readAutomation(friday([act], { tools: [act.tool] }));
  checkActs(a);
  assert.deepEqual(standingIn(a), [{ ...act, people: [] }]);
  for (const field of ['shop.example', '/routine', 'helper', 'the bill', 'City Power', 'tidy', '2.0.0'])
    assert.ok(actWords(undefined, act).includes(field), field);
  const invalid = { ...act, only: { pays: { ...only.pays, minor: -1 } } };
  assert.throws(() => readAutomation(friday([invalid])), codeIs('invalid_argument'));
});
