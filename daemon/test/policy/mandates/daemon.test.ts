import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { ApprovalCard, JsonObject, MandateOffer } from '@xinu/proto';
import { registerSubjectRule } from '../../../src/policy/registries.ts';
import { textOf } from '../../support/loop-lab.ts';
import { mandateApp } from '../../support/mandate-app.ts';
import type { Turn } from '../../support/scripted-provider/script.ts';
import { factsOf, fakeTool } from '../../support/tool-start.ts';
import { type WholeDaemon, wholeDaemon } from '../../support/whole-daemon.ts';

const DAY = 24 * 60 * 60_000;
const DOLLAR = 1_000_000;
const board = { kind: 'app', bundleId: 'example.board', nodeId: 'host' } as const;
const calls = (name: string, args: JsonObject): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});
const posts = calls('post', { op: 'send', text: 'See you at noon' });
const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
const mandateCall = (operation: string, args: JsonObject): Turn =>
  calls('tool_call', { op: 'call', name: 'mandate', operation, args });

/** The daemon as it ships, with one tool more, which posts to a board outside. */
async function withBoard(t: TestContext, turns: Turn[]) {
  const post = fakeTool(
    'post',
    { send: { effect: 'external_effect' } },
    {
      facts: (_, args) =>
        Promise.resolve(
          factsOf({
            ...{ target: { app: board.bundleId }, subject: board },
            payload: new TextEncoder().encode(JSON.stringify(args)),
          }),
        ),
    },
  );
  const d = await wholeDaemon(t, turns, {
    tools: [post],
    rules: () => registerSubjectRule('post', 'send', null, () => [board]),
  });
  return { d, post, app: mandateApp(d, d.phone) };
}

const cardsOf = <T>(d: WholeDaemon, kind: string): { id: string; run: string; state: string; body: T }[] =>
  d.rows('SELECT id, run_id, state, body FROM cards WHERE kind = ? ORDER BY id', kind).map((c) => ({
    ...{ id: String(c['id']), run: String(c['run_id']), state: String(c['state']) },
    body: JSON.parse(String(c['body'])) as T,
  }));

test('mandate.daemon: what the owner allows on a card holds from then on, until one tap ends it', async (t) => {
  const turns = [posts, says('Posted.'), posts, says('Posted again.'), posts];
  const { d, post, app } = await withBoard(t, turns);
  const thread = await d.thread();
  assert.equal(await d.ask(thread, 'Tell the board.'), 'needs_owner', d.lines.slice(-8).join(''));
  const [card] = cardsOf<ApprovalCard>(d, 'approval');
  assert.ok(card !== undefined);
  await app.fromNowOn(card.body);
  assert.equal(await d.settled(card.run, 'needs_owner'), 'succeeded');
  assert.equal(await d.ask(thread, 'And once more.'), 'succeeded', 'nobody was asked');
  assert.equal(post.ran.length, 2);

  const { mandates } = await app.all();
  const [m] = mandates;
  assert.ok(m !== undefined && mandates.length === 1);
  assert.deepEqual([m.everyday, m.state, m.space, m.terms.length], [true, 'in_force', 'personal', 1]);
  assert.equal(m.terms[0]?.usedToday, 1);

  // Less of it needs no signature, and a change of an older sheet than that of now is refused.
  const less = await app.shrink(m, { awayDays: 1 });
  assert.equal(less.revision, m.revision + 1);
  await assert.rejects(app.shrink(m, { awayDays: 1 }), /conflict/);
  assert.equal((await app.stop(less)).state, 'stopped');
  assert.equal(await d.ask(thread, 'And again.'), 'needs_owner', 'the next one asks');
  assert.equal(post.ran.length, 2);

  // The work with a model has a price, and the report names whether somebody was there.
  const { selection } = await app.usage(`?from=${d.host.clock.now() - DAY}&to=${d.host.clock.now() + DAY}`);
  assert.deepEqual(
    selection.byAttended.map((x) => x.attended),
    ['yes'],
  );
  assert.ok(selection.settledMicro > 0);
  assert.equal((await app.usage(`?from=0&to=${DAY}`)).selection.settledMicro, 0);
  d.script.check();
});

test('mandate.daemon_same_yes: after the third yes to one act a card names "From now on", and no card does so again', async (t) => {
  const { d, post, app } = await withBoard(
    t,
    Array.from({ length: 6 }, () => [posts, says('Posted.')]).flat(),
  );
  const thread = await d.thread();
  const named: boolean[] = [];
  for (let n = 0; n < 5; n += 1) {
    assert.equal(await d.ask(thread, 'Tell the board.'), 'needs_owner', d.lines.slice(-8).join(''));
    const card = cardsOf<ApprovalCard>(d, 'approval').findLast((c) => c.state === 'open');
    assert.ok(card !== undefined);
    named.push(card.body.rule.includes('"From now on" lets it go'));
    if (n < 4) await d.approve();
    // It is there on every card. The sentence only says so.
    else await app.fromNowOn(card.body);
    assert.equal(await d.settled(card.run, 'needs_owner'), 'succeeded');
  }
  assert.deepEqual(named, [false, false, false, true, false]);
  assert.equal(await d.ask(thread, 'And again.'), 'succeeded');
  assert.equal(post.ran.length, 6);
  d.script.check();
});

test('mandate.daemon_same_yes: a card that went away unanswered has not offered it, so the next one does', async (t) => {
  const { d } = await withBoard(t, [
    ...Array.from({ length: 3 }, () => [posts, says('Posted.')]).flat(),
    posts,
    ...Array.from({ length: 2 }, () => [posts, says('Posted.')]).flat(),
  ]);
  const thread = await d.thread();
  const named: boolean[] = [];
  for (let n = 0; n < 6; n += 1) {
    assert.equal(await d.ask(thread, 'Tell the board.'), 'needs_owner', d.lines.slice(-8).join(''));
    const card = cardsOf<ApprovalCard>(d, 'approval').findLast((c) => c.state === 'open');
    assert.ok(card !== undefined);
    named.push(card.body.rule.includes('"From now on" lets it go'));
    if (n === 3) {
      await d.phone.change('POST', `/runs/${card.run}/cancel`);
      assert.equal(await d.settled(card.run, 'needs_owner'), 'cancelled');
      const [gone] = d.rows('SELECT state, resolved_by FROM cards WHERE id = ?', card.id);
      assert.deepEqual([gone?.['state'] === 'open', gone?.['resolved_by']], [false, null]);
    } else {
      await d.approve();
      assert.equal(await d.settled(card.run, 'needs_owner'), 'succeeded');
    }
  }
  assert.deepEqual(named, [false, false, false, true, true, false]);
  d.script.check();
});

/** The page of the rules ends one permission, not its whole sheet. It goes over the wire as the app sends it. */
test('mandate.daemon_grant: a permission that is taken back holds no more, whoever does it and however soon', async (t) => {
  const round = [posts, says('Posted.'), posts];
  const { d, post } = await withBoard(t, [...round, ...round, ...round, ...round]);
  const later = await d.clients.device('phone').pair(d.host.port('pairing').begin().qr);
  const rounds = [d.phone, later].flatMap((phone) => [false, true].map((atOnce) => ({ phone, atOnce })));
  for (const [n, { phone, atOnce }] of rounds.entries()) {
    const app = mandateApp(d, phone);
    const thread = await d.thread();
    const grants = async () =>
      ((await phone.call('GET', '/policy')) as unknown as { grants: { id: string }[] }).grants;
    assert.equal(await d.ask(thread, 'Tell the board.'), 'needs_owner', d.lines.slice(-8).join(''));
    const card = cardsOf<ApprovalCard>(d, 'approval').findLast((c) => c.state === 'open');
    assert.ok(card !== undefined);
    await app.fromNowOn(card.body);
    const done = d.settled(card.run, 'needs_owner');
    // The task that asked may still be at work when the owner changes their mind.
    if (!atOnce) assert.equal(await done, 'succeeded', d.lines.slice(-8).join(''));
    const [grant, ...others] = await grants();
    assert.ok(grant !== undefined && others.length === 0);

    assert.deepEqual(await phone.change('POST', `/grants/${grant.id}/revoke`), { grantId: grant.id });
    assert.deepEqual(await grants(), []);
    assert.equal(await done, 'succeeded', 'the yes for this one act stands');
    assert.deepEqual(await grants(), []);
    assert.equal(await d.ask(thread, 'And again.'), 'needs_owner', 'the next one asks');
    assert.equal(post.ran.length, n + 1);
  }
  d.script.check();
});

test('mandate.daemon: a bot lays a sheet before the owner, and only the owner gives it force', async (t) => {
  const wish = {
    purpose: 'Keeps the board up to date.',
    add: [{ tool: 'post', operation: 'send', subject: { ...board }, perDay: 3 }],
    balance: { modelDayMicro: DOLLAR, modelMonthMicro: 5 * DOLLAR },
  };
  const { d, app } = await withBoard(t, [
    mandateCall('propose', wish),
    says('It waits for you.'),
    mandateCall('status', {}),
    says('It may post three times a day.'),
  ]);
  const thread = await d.thread();
  assert.equal(await d.ask(thread, 'Look after the board.'), 'succeeded', d.lines.slice(-8).join(''));
  const [card] = cardsOf<{ offers: MandateOffer[] }>(d, 'mandate');
  const { mandates, waiting } = await app.all();
  assert.deepEqual([mandates.length, waiting.length, card?.state], [0, 1, 'open']);
  const [offer] = waiting;
  assert.ok(offer !== undefined);
  assert.deepEqual(card?.body.offers, waiting, 'the card and the list show one sheet');
  assert.deepEqual([offer.sheet.purposeBy, offer.sheet.purpose], ['bot', wish.purpose]);
  assert.match(offer.source ?? '', /in a chat with you/);

  // What the owner changes before signing is drawn again, and the wider sheet of before is worth nothing.
  const early = app.sign(offer);
  const { mandateId, ...bare } = { mandateId: offer.sheet.mandateId, ...wish };
  const mine = await app.stage({ pendingId: offer.pendingId, ...bare, awayDays: 2 });
  assert.equal(mine.sheet.mandateId, mandateId);
  await assert.rejects(app.confirm(early), /approval_mismatch|conflict/);
  await assert.rejects(app.confirm(app.sign(mine, { awayDays: 300 })), /approval_mismatch/);
  assert.equal((await app.all()).mandates.length, 0);
  const [done] = await app.confirm(app.sign(mine));
  assert.equal(done?.state, 'in_force');
  assert.equal(cardsOf(d, 'mandate')[0]?.state, 'resolved');
  const [m] = (await app.all()).mandates;
  assert.deepEqual([m?.awayDays, m?.left.dayMicro, m?.terms[0]?.leftToday], [2, DOLLAR, 3]);

  assert.equal(await d.ask(thread, 'What may you do?'), 'succeeded');
  const told = textOf(d.script.seen.at(-1) ?? assert.fail());
  assert.match(told, /Keeps the board up to date\./);
  assert.match(told, /3 left today/);
  d.script.check();
});

test('mandate.daemon_private: of what a private talk had signed, a shared one and another device learn nothing', async (t) => {
  const wish = {
    purpose: 'Keeps the secret board.',
    add: [{ tool: 'post', operation: 'send', subject: { ...board }, perDay: 3 }],
  };
  const { d, app } = await withBoard(t, [
    ...[mandateCall('propose', wish), says('It waits for you.')],
    ...[mandateCall('status', {}), says('Nothing is signed.')],
    ...[mandateCall('status', {}), says('It may post three times a day.')],
  ]);
  const other = await d.clients.device('phone').pair(d.host.port('pairing').begin().qr);
  const [own, open] = [await d.thread(), await d.thread()];
  d.store.tx((x) => x.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([d.phone.id, own]));
  assert.equal(await d.ask(own, 'Look after the board.'), 'succeeded', d.lines.slice(-8).join(''));
  await app.confirm(app.sign((await app.all()).waiting[0] ?? assert.fail('no sheet waits')));
  const told = (): string => textOf(d.script.seen.at(-1) ?? assert.fail());
  assert.equal(await d.ask(open, 'What may you do?'), 'succeeded');
  assert.doesNotMatch(told(), /secret board/);
  assert.equal(await d.ask(own, 'What may you do?'), 'succeeded');
  assert.match(told(), /secret board/);
  for (const [device, hears] of [
    [d.phone, true],
    [other, false],
  ] as const) {
    await device.sync();
    const all = [device.applied(), await device.snapshot(), await device.call('GET', '/mandates')];
    assert.equal(JSON.stringify(all).includes('secret board'), hears);
  }
  d.script.check();
});

test('mandate.daemon_killed: a daemon that dies as the owner signs has all of the sheet or none, and never two', async (t) => {
  for (const [point, isThere] of [
    ['before_accept_commit', false],
    ['after_accept_commit', true],
  ] as const)
    await t.test(point, async (t) => {
      const { d, app } = await withBoard(t, []);
      const offer = await app.stage({
        ...{
          purpose: 'Keeps the board up to date.',
          add: [{ ...draftOfBoard }, { ...draftOfBoard, operation: 'edit' }],
        },
        balance: { modelDayMicro: DOLLAR, modelMonthMicro: 5 * DOLLAR },
      });
      const body = {
        clientOpId: 'the-one-tap-000001',
        selections: [app.sign(offer)] as unknown as JsonObject[],
      };
      d.phone.drop();
      const first = await d.asProcess({ XINU_FAULT: `${point}:1` });
      await d.phone.call('POST', '/mandates/confirm', body).catch(() => undefined);
      assert.deepEqual(await first.ended, { code: null, signal: 'SIGKILL' });
      const count = (sql: string): unknown => d.rows(`SELECT count(*) AS n FROM ${sql}`)[0]?.['n'];
      const rows = () => [
        ...[count("mandates WHERE state = 'in_force'"), count('grants WHERE mandate_id IS NOT NULL')],
        count("mandate_drafts WHERE state = 'open'"),
      ];
      assert.deepEqual(rows(), isThere ? [1, 2, 0] : [0, 0, 1]);

      const second = await d.asProcess();
      const answer = await d.phone.call('POST', '/mandates/confirm', body);
      const { mandates, waiting } = await app.all();
      assert.deepEqual(
        [mandates.map((m) => [m.mandateId, m.revision, m.terms.length]), waiting],
        [[[offer.sheet.mandateId, 1, 2]], []],
      );
      assert.deepEqual(answer['mandates'], [
        { mandateId: offer.sheet.mandateId, revision: 1, state: 'in_force' },
      ]);
      await second.helper.call('daemon.shutdown', {});
      await second.ended;
      assert.deepEqual(rows(), [1, 2, 0]);
    });
});
const draftOfBoard = { tool: 'post', operation: 'send', subject: { ...board } };
