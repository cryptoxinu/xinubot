import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { ApprovalCard, JsonObject, Labels, MessageBlock } from '@xinu/proto';
import { PRESENT } from '../../src/access/rows.ts';
import { registerEffect } from '../../src/engine/registry.ts';
import { registerFacts, registerSubjectRule, siteOfLookup } from '../../src/policy/index.ts';
import { type Decision, RECIPIENT_KINDS } from '../../src/policy/types.ts';
import type { Call } from '../fakes/fixture-tools.ts';
import { rest } from '../support/engine-start.ts';
import { manifests, turnOn, wireAccess } from '../support/full-access.ts';
import { mandateLab } from '../support/mandate-lab.ts';
import { BOTH, PRIVATE, type PolicyTest, TAINTED, accountId } from '../support/policy-start.ts';
import { ruleIds, table } from '../support/policy-table.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import { account } from '../support/web-lab.ts';

const FLY = 'https://www.flywell.com';
const CARS = 'https://www.wheelhire.com';
const bytes = (s: string): Uint8Array => new TextEncoder().encode(s);
const wire = (): void => {
  registerEffect({ tool: 'browser', operation: 'act', timeoutMs: 1000, by: 'run' });
  registerFacts('browser', '*', []);
  registerSubjectRule('browser', 'act', null, siteOfLookup);
};
/** A press that code has classed, as the browser tool states it. */
const press = (origin: string, o: { is?: string; account?: string; control?: string } = {}): Call => {
  const { is = 'lookup', account = null, control = 'Search' } = o;
  const target: JsonObject = {
    ...{ origin, url: `${origin}/`, control, role: 'button', class: is },
    ...(account === null ? {} : { account }),
  };
  return {
    ...{ tool: 'browser', operation: 'act', effect: is === 'read' ? 'read' : 'external_effect' },
    ...{ target, account, risks: [], subject: siteOfLookup(target)[0] ?? null },
    payload: bytes(`Press button “${control}” on ${origin}`),
  };
};
const typing = (origin: string, text: string, o: { fromResults?: true; is?: string } = {}): Call => ({
  ...press(origin, { is: o.is ?? 'lookup', control: 'From' }),
  ...{ effect: 'read', payload: bytes(`Type into “From” on ${origin}\nText: ${text}`) },
  typed: { origin, text, ...(o.fromResults === undefined ? {} : { fromResults: true }) },
});
const said = (d: Decision): string => `${d.answer} ${ruleIds(d).join()}`;

async function lab(t: TestContext, ...blocks: (string | MessageBlock[])[]) {
  const x = await table(t, { wire });
  for (const b of blocks) x.p.say(x.w.run.threadId, b);
  await rest();
  return x;
}
const fact = (
  p: PolicyTest,
  predicate: string,
  value: string,
  o: { scope?: string; sensitivity?: string; knownTo?: string[]; origin?: string } = {},
): void => {
  const { scope = 'owner', sensitivity = 'normal', knownTo, origin = 'owner' } = o;
  p.tx((t) =>
    t
      .prepare(
        `INSERT INTO facts (id, kind, scope, space, subject, predicate, value, valid_from, origin, labels, sensitivity,
           known_to, known_by, unsure, confidence, search_terms, created_at)
         VALUES (?, 'fact', ?, ?, 'owner', ?, ?, 1, ?, '{}', ?, ?, 'rule', 0, 1, '', 1)`,
      )
      .run([
        ...[p.newId('fct'), scope, scope === 'owner' ? null : 'work', predicate, value, origin, sensitivity],
        knownTo === undefined ? null : JSON.stringify(knownTo),
      ]),
  );
};

test('errand.named: the message that names a site is the yes for looking things up there, and for nothing else', async (t) => {
  const { p, judge } = await lab(t, 'Find flights from Zurich to Rome on 3 March for 2 on flywell.com');
  for (const labels of [NO_LABELS, TAINTED, PRIVATE, BOTH]) {
    assert.equal(said(await judge(press(FLY), labels)), 'allow errand.named');
    for (const text of [
      'Zurich',
      'zurich',
      'Rome',
      'ZRH',
      '2027-03-03',
      '3 March 2027',
      '2',
      'cheap flights Zurich Rome',
      '',
    ])
      assert.equal(
        (await judge(typing(FLY, text), labels)).answer,
        'allow',
        `${text}: ${JSON.stringify(labels)}`,
      );
  }
  assert.equal(said(await judge(press(FLY), BOTH, { mode: 'run_everything' })), 'allow errand.named');
  assert.equal(said(await judge(press(FLY), BOTH, { mode: 'read_only' })), 'block mode.read_only');
  // Another class of act is judged as before, and so is what the owner did not say.
  assert.match(said(await judge(press(FLY, { is: 'write' }), BOTH)), /^ask .*mode\.ask/);
  for (const text of [
    'Alex Example',
    'alex@example.com',
    '+44 20 7946 0958',
    '4711',
    'the code of the safe is blue',
  ])
    assert.match(said(await judge(typing(FLY, text), BOTH)), /^ask .*tight\.disclosure/, text);
  // The owner's word in the settings is above it.
  p.item('thing_setting', 'primary/work/browser.act', 'always_ask');
  assert.equal((await judge(press(FLY), BOTH)).answer, 'ask');
});

test('errand.card: a site that nobody named has one card for the task, and the yes covers the rest of it', async (t) => {
  const { p, w, judge } = await lab(t, 'Compare rental cars in Rome for me');
  assert.equal(
    (await judge(typing(CARS, 'Rome'), TAINTED)).answer,
    'allow',
    'a few signs go unasked, as before',
  );
  const { action, decision } = await p.propose(w.ctx, { ...typing(CARS, 'Rome'), labels: BOTH });
  assert.deepEqual(
    [said(decision), decision.choices],
    ['ask errand.site', ['task', 'always', 'never', 'deny']],
  );
  const id = action?.id ?? assert.fail('no action');
  const { body } = p.card(id) as { body: ApprovalCard };
  assert.match(body.summary, /^Let \S.* search on www\.wheelhire\.com\?/);
  assert.match(body.rule, /You did not name this site.*\(errand\.site\)/);
  assert.deepEqual([body.covers, body.grant?.subject], [[], { kind: 'site', origin: CARS }]);
  p.decide(id, 'task');
  for (const call of [press(CARS), typing(CARS, 'Rome'), press(CARS, { control: 'Next' })])
    assert.match(said(await judge(call, BOTH)), /^allow .*grant\./);
  // For this site, for looking things up, and for this task.
  assert.match(said(await judge(press(FLY), BOTH)), /^ask errand\.site/);
  assert.match(said(await judge(press(CARS, { is: 'write' }), BOTH)), /^ask /);
  assert.match(said(await judge(typing(CARS, 'Alex Example'), BOTH)), /^ask /);
  const later = await p.atWork();
  assert.match(said(await p.judge(later.ctx, press(CARS), { labels: BOTH })), /^ask errand\.site/);
});

test('errand.always: a standing yes serves an automation, and the word in a talk does not', async (t) => {
  const { p, w, judge } = await lab(t, 'Watch the fares on flywell.com every morning');
  const automatic = { source: 'automation', attended: 0 };
  assert.equal(said(await judge(press(FLY), BOTH)), 'allow errand.named');
  const d = await judge(press(FLY), BOTH, automatic);
  assert.deepEqual([said(d), d.choices], ['ask errand.site', ['task', 'always', 'never', 'deny']]);
  p.tx((t) =>
    t.prepare("UPDATE runs SET source = 'owner', automation = 'fares' WHERE id = ?").run([w.run.id]),
  );
  assert.match(said(await p.judge(w.ctx, press(FLY), { labels: BOTH })), /^ask errand\.site/);
  p.grant({ tool: 'browser', operation: 'act', subject: { kind: 'site', origin: FLY } });
  assert.match(said(await judge(press(FLY), BOTH, automatic)), /^allow .*mandate\./);
  assert.match(said(await judge(press(CARS), BOTH, automatic)), /^ask errand\.site/);
});

test('errand.no: a no holds for the task, a "never" for good, and the model hears what to do instead', async (t) => {
  const { p, w, judge } = await lab(t, 'Compare rental cars in Rome for me');
  const first = await p.propose(w.ctx, { ...press(CARS), labels: BOTH });
  p.decide(first.action?.id ?? '', 'deny');
  const d = await judge(press(CARS), BOTH);
  assert.equal(said(d), 'block errand.refused');
  const why = p.port('policy').refusalText(d) ?? '';
  assert.match(why, /another source/);
  assert.doesNotMatch(why, /polic|terms|allowed/i);
  const second = await p.propose(w.ctx, { ...press(FLY), labels: BOTH });
  p.decide(second.action?.id ?? '', 'never');
  const later = await p.atWork();
  assert.match(said(await p.judge(later.ctx, press(FLY), { labels: BOTH })), /^block denial\./);
  assert.match(said(await p.judge(later.ctx, press(CARS), { labels: BOTH })), /^ask errand\.site/);
});

test('errand.last_word: what the owner said last of a site counts, and a command line says nothing', async (t) => {
  const { p, w, judge } = await lab(
    t,
    'Compare cars, look at flywell.com too',
    "Actually don't use flywell.com",
  );
  assert.equal(said(await judge(press(FLY), BOTH)), 'ask errand.site');
  p.say(w.run.threadId, 'Fine, check Flywell after all');
  await rest();
  assert.equal(said(await judge(press(FLY), BOTH)), 'allow errand.named');
  p.say(w.run.threadId, 'And wheelhire.com', p.device('line', { kind: 'cli' }));
  await rest();
  assert.match(said(await judge(press(CARS), BOTH)), /^ask cli_cap/);
  assert.match(said(await judge(press(FLY), BOTH)), /^ask cli_cap/);
  // Typing alone is no effect outside, and a page can read it all the same.
  assert.match(said(await judge(typing(FLY, 'cars'), BOTH)), /^ask .*tight\.disclosure/);
});

test('errand.in_question: a device that the owner has not called theirs names no site, and no yes counts beside it', async (t) => {
  const { p, w, judge } = await lab(t, 'Compare cars, look at flywell.com too');
  assert.equal(said(await judge(press(FLY), BOTH)), 'allow errand.named');
  assert.match(said(await judge(typing(FLY, 'cars'), BOTH)), /^allow/);
  const other = p.device('other', { kind: 'phone' });
  p.tx((x) =>
    x.prepare('UPDATE devices SET let_in_by = ? WHERE id = ?').run([p.phone.deviceId, other.deviceId]),
  );
  p.say(w.run.threadId, 'And wheelhire.com', other);
  await rest();
  for (const site of [FLY, CARS]) {
    assert.match(said(await judge(press(site), BOTH)), /^ask device_cap/, site);
    assert.match(said(await judge(typing(site, 'cars'), BOTH)), /^ask .*tight\.disclosure/, site);
  }
});

test('errand.device_gone: what a removed device began rests on no word of the talk any more', async (t) => {
  const { p } = await lab(t);
  const thread = p.thread();
  p.say(thread, 'Find flights to Rome on flywell.com');
  const lost = p.device('lost', { kind: 'phone' });
  const w = await p.atWork({ thread, device: lost.deviceId });
  assert.equal(said(await p.judge(w.ctx, press(FLY), { labels: BOTH })), 'allow errand.named');
  p.tx((x) =>
    x
      .prepare("UPDATE devices SET state = 'revoked', revoked_at = ? WHERE id = ?")
      .run([p.clock.now(), lost.deviceId]),
  );
  assert.match(said(await p.judge(w.ctx, press(FLY), { labels: BOTH })), /^ask device_gone/);
  assert.match(said(await p.judge(w.ctx, typing(FLY, 'Rome'), { labels: BOTH })), /^ask .*tight\.disclosure/);
  await w.end();
  const next = await p.atWork({ thread });
  assert.equal(said(await p.judge(next.ctx, press(FLY), { labels: BOTH })), 'allow errand.named');
  await next.end();
});

test('errand.answered: a run whose card such a device has answered asks, whichever card that was', async (t) => {
  const { p } = await mandateLab(t, { wire });
  const lost = p.device('lost', { kind: 'phone' });
  p.tx((x) => x.prepare("UPDATE devices SET state = 'revoked' WHERE id = ?").run([lost.deviceId]));
  for (const [i, kind] of ['question', 'redact_review', 'file_handoff'].entries()) {
    const thread = p.thread();
    p.say(thread, 'Find flights to Rome on flywell.com');
    const w = await p.atWork({ thread });
    assert.equal(said(await p.judge(w.ctx, press(FLY), { labels: BOTH })), 'allow errand.named');
    p.tx((x) =>
      x
        .prepare(
          `INSERT INTO cards (id, thread_id, run_id, kind, state, body, created_by, labels, resolved_by, resolved_at,
             created_at) VALUES (?, ?, ?, ?, 'resolved', '{}', 'bot', '{}', ?, 1, 1)`,
        )
        .run([`crd_${String(i).padStart(26, '0')}`, thread, w.run.id, kind, lost.deviceId]),
    );
    assert.match(said(await p.judge(w.ctx, press(FLY), { labels: BOTH })), /^ask device_gone/, kind);
    await w.end();
  }
});

test('errand.mandate: work of a mandate looks things up where its sheet says, and not by a word of the talk', async (t) => {
  const lab = await mandateLab(t, { wire });
  const { p } = lab;
  const term = { tool: 'browser', operation: 'act', subject: { kind: 'site' as const, origin: CARS } };
  const id = await lab.made({ add: [term] });
  const thread = p.thread();
  p.say(thread, 'Find flights to Rome on flywell.com');
  const w = await lab.bound(id, { thread, attended: 1, source: 'owner' });
  assert.match(said(await p.judge(w.ctx, press(FLY))), /^ask mandate\.sheet/);
  assert.match(said(await p.judge(w.ctx, press(CARS))), /^allow .*mandate\./);
  assert.match(said(await p.judge(w.ctx, press(CARS, { is: 'write' }))), /^ask mandate\.sheet/);
  await w.end();
});

test('errand.always_card: "Always" on the card puts the site on the everyday sheet of the bot', async (t) => {
  const { p } = await mandateLab(t, { wire });
  const w = await p.atWork();
  const first = await p.propose(w.ctx, { ...press(CARS), labels: BOTH });
  const id = first.action?.id ?? assert.fail('no action');
  const { body } = p.card(id) as { body: ApprovalCard };
  assert.deepEqual(body.choices, ['task', 'always', 'never', 'deny']);
  assert.ok(body.selection !== undefined, 'the sheet stands on the card');
  p.decide(id, 'always');
  await w.end();
  const later = await p.atWork({ attended: 0, source: 'automation' });
  assert.match(said(await p.judge(later.ctx, press(CARS), { labels: BOTH })), /^allow .*mandate\./);
  assert.match(said(await p.judge(later.ctx, press(CARS, { is: 'write' }), { labels: BOTH })), /^ask /);
  assert.match(said(await p.judge(later.ctx, press(FLY), { labels: BOTH })), /^ask errand\.site/);
  await later.end();
});

test('errand.tap: what a tap on a view began has no yes from the talk, and neither has a doubt', async (t) => {
  const { p } = await lab(t);
  const thread = p.thread();
  p.say(thread, 'Find flights to Rome on flywell.com, and everywhere except on wheelhire.com');
  const asked = await p.atWork({ thread });
  assert.equal(said(await p.judge(asked.ctx, press(FLY), { labels: BOTH })), 'allow errand.named');
  assert.equal(said(await p.judge(asked.ctx, press(CARS), { labels: BOTH })), 'ask errand.site');
  await asked.end();
  p.tx((x) =>
    x.acceptViewTap({
      ...{ deviceId: p.phone.deviceId, clientOpId: 'tap1', threadId: thread, untrusted: true },
      block: {
        ...{ type: 'view_action', view: 'vw_01JZ0000000000000000000009', rev: 1, action: 'send' },
        ...{ label: 'Search', device: p.phone.deviceId, ask: 'Search', about: '', values: {} },
      },
    }),
  );
  const tapped = await p.atWork({ thread });
  assert.equal(said(await p.judge(tapped.ctx, press(FLY), { labels: BOTH })), 'ask errand.site');
  await tapped.end();
});

test('errand.told: remembered facts that this space may use go into a search, and no others', async (t) => {
  const { p, judge } = await lab(t, 'Compare rental prices with my company code on wheelhire.com');
  fact(p, 'uses/rental code', 'XK77-204 at the car rental');
  fact(p, 'uses/other', 'QQ11-300', { scope: 'space:work', knownTo: ['another-bot'] });
  fact(p, 'condition', 'Morbus Example', { scope: 'space:work', sensitivity: 'sensitive' });
  fact(p, 'place/home', 'Example Street 5');
  fact(p, 'said', 'Blue Harbour');
  fact(p, 'uses/claimed', 'ZZ99-111', { origin: 'untrusted' });
  assert.match(said(await judge(typing(CARS, 'XK77-204'), BOTH)), /^allow/);
  for (const text of ['QQ11-300', 'Morbus Example', 'Example Street 5', 'Blue Harbour', 'ZZ99-111', 'XK77'])
    assert.match(
      said(await judge(typing(CARS, text), BOTH)),
      text === 'XK77' ? /^allow/ : /^ask .*tight\.disclosure/,
      text,
    );
  // What stood in a public result of this task, as the tool found it.
  assert.match(said(await judge(typing(CARS, 'Fiumicino Terminal'), BOTH)), /^ask/);
  assert.match(said(await judge(typing(CARS, 'Fiumicino Terminal', { fromResults: true }), BOTH)), /^allow/);
  assert.match(said(await judge(typing(CARS, 'alex@example.com', { fromResults: true }), BOTH)), /^ask/);
  // A field that asks who the owner is has no such class.
  assert.match(said(await judge(typing(CARS, 'XK77-204', { is: 'read' }), BOTH)), /^ask/);
});

test('errand.much: told texts have a limit for each site and task, and after it a text is judged as before', async (t) => {
  const { p, judge } = await lab(t, `Search flywell.com for ${'zurich '.repeat(20)}`);
  const text = 'zurich zurich zurich zurich zurich';
  let n = 0;
  while ((await judge(typing(FLY, text), BOTH)).answer === 'allow') n += 1;
  assert.equal(n, Math.floor(512 / text.length));
  assert.equal(said(await judge(press(FLY), BOTH)), 'allow errand.named', 'a press tells nothing new');
  assert.equal(p.cards('approval').length, 0);
});

test('errand.account: in a site where the owner is signed in the yes is that they connected it, in what they began', async (t) => {
  const { p, judge } = await lab(t, 'What do my points buy next month?');
  const id = accountId('points');
  const labels: Labels = { ...BOTH, privateSources: [`site:${id}`] };
  account(p, id, 'site');
  p.tx((t) => t.prepare('UPDATE accounts SET origin_url = ? WHERE id = ?').run([CARS, id]));
  assert.equal(said(await judge(press(CARS, { account: id }), labels)), 'allow errand.account');
  // A frame of somebody else in that tab is not the site that they connected.
  assert.match(said(await judge(press(FLY, { account: id }), labels)), /^ask errand\.site/);
  assert.match(
    said(await judge(press(CARS, { account: id }), labels, { source: 'automation' })),
    /^ask errand\.site/,
  );
});

test('errand.full_access: it turns on no press on a site, and "Ask first" takes no word of the owner back', async (t) => {
  const withAccess = async (t: TestContext) => {
    const x = await table(t, {
      wire(h) {
        wire();
        wireAccess(h, manifests(PRESENT));
      },
    });
    x.p.say(x.w.run.threadId, 'Find flights from Zurich to Rome on flywell.com');
    await rest();
    return x;
  };
  await t.test('with everything on that can be turned on', async (t) => {
    const { p, judge } = await withAccess(t);
    turnOn(p, RECIPIENT_KINDS, PRESENT);
    assert.equal(said(await judge(press(FLY, { is: 'write' }))), 'ask mode.ask');
    assert.match(said(await judge(typing(FLY, 'Alex Example'), BOTH)), /^ask .*tight\.disclosure/);
    assert.equal(said(await judge(press(FLY), BOTH)), 'allow errand.named');
    assert.equal(said(await judge(press(CARS), BOTH)), 'ask errand.site');
    // A tab is text from outside, so the mode answers no press either, and looking something up goes on.
    const byMode = { mode: 'run_everything' };
    assert.match(said(await judge(press(FLY, { is: 'write' }), TAINTED, byMode)), /^ask .*tight\.untrusted/);
    assert.equal(said(await judge(press(FLY), TAINTED, byMode)), 'allow errand.named');
  });
  await t.test('with "Ask first"', async (t) => {
    const { p, judge } = await withAccess(t);
    p.item('thing_setting', 'full_access', 'ask_first');
    assert.equal(said(await judge(press(FLY), BOTH, { mode: 'run_everything' })), 'allow errand.named');
    assert.match(said(await judge(press(CARS), NO_LABELS, { mode: 'run_everything' })), /^ask errand\.site/);
    assert.match(
      said(await judge(press(FLY, { is: 'write' }), NO_LABELS, { mode: 'run_everything' })),
      /^ask /,
    );
  });
});
