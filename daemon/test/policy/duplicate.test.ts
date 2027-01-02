import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { CardRecord } from '@xinu/proto';
import { meta } from '../../src/engine/rows.ts';
import { mailFromDesktop } from '../../src/connectors/mail/send-facts.ts';
import { registerDesktopTarget } from '../../src/engine/registry.ts';
import { keysUnder, placesUnder } from '../../src/engine/send-keys.ts';
import type { RunContext } from '../../src/engine/types.ts';
import { cardAnswers } from '../../src/gateway/ports.ts';
import { type Call, mail, post, reply, send } from '../fakes/fixture-tools.ts';
import { rest, until } from '../support/engine-start.ts';
import { type PolicyTest, policyStart } from '../support/policy-start.ts';
import { ruleIds } from '../support/policy-table.ts';
import { race, reasonOf, settled } from '../support/race.ts';

const HOUR = 60 * 60_000;
const TEXT = 'See you at noon';

async function start(t: TestContext): Promise<PolicyTest> {
  const p = await policyStart(t);
  p.known(p.mail, 'sam@known.example');
  p.known(p.slack, 'C1', 'C2');
  return p;
}
const first = (p: PolicyTest, o: Partial<Call> = {}): Call =>
  send(post(p.slack), TEXT, { intentId: 'i1', ...o });

/** An earlier send, as it stands in the rows. */
type Before = { state: string; hours: number };
const ACTIONS: Record<string, Before> = {
  dispatched: { state: 'dispatched', hours: 0 },
  unconfirmed: { state: 'unconfirmed', hours: 0 },
  'unconfirmed for long': { state: 'unconfirmed', hours: 240 },
  'confirmed 23 hours ago': { state: 'confirmed', hours: 23 },
  'confirmed 25 hours ago': { state: 'confirmed', hours: 25 },
  failed: { state: 'failed', hours: 0 },
  refused: { state: 'refused', hours: 0 },
  expired: { state: 'expired', hours: 0 },
  superseded: { state: 'superseded', hours: 0 },
  proposed: { state: 'proposed', hours: 0 },
};
const HANDOFFS: Record<string, Before> = {
  open: { state: 'open', hours: 0 },
  unknown: { state: 'unknown', hours: 240 },
  'reported 23 hours ago': { state: 'reported', hours: 23 },
  'reported 25 hours ago': { state: 'reported', hours: 25 },
  'seen 23 hours ago': { state: 'seen', hours: 23 },
  'not sent': { state: 'not_sent', hours: 0 },
};
/** What each kind of next send meets, for an earlier one that is unresolved and for one that went. */
const NEXT: Record<
  string,
  { call: (p: PolicyTest) => Call; unresolved: string | null; recent: string | null }
> = {
  'the same intent and text': { call: (p) => first(p), unresolved: 'dup.unresolved', recent: 'dup.recent' },
  'the same intent, rewritten': {
    call: (p) => ({ ...first(p), payload: new TextEncoder().encode('Noon then') }),
    ...{ unresolved: 'dup.unresolved', recent: 'dup.recent' },
  },
  'the same text for another reason': {
    call: (p) => first(p, { intentId: 'i2' }),
    ...{ unresolved: 'dup.unresolved', recent: 'dup.recent' },
  },
  'another text to the same place': {
    call: (p) => send(post(p.slack), 'Bring the slides', { intentId: 'i2' }),
    ...{ unresolved: 'dup.other_text', recent: null },
  },
  'the same intent elsewhere': {
    call: (p) => send(post(p.slack, 'C2'), TEXT, { intentId: 'i1' }),
    ...{ unresolved: 'dup.other_target', recent: 'dup.other_target' },
  },
  'something else elsewhere': {
    call: (p) => send(post(p.slack, 'C2'), 'Hello', { intentId: 'i2' }),
    ...{ unresolved: null, recent: null },
  },
};

test('duplicate.table', async (t) => {
  for (const source of ['an action', 'a hand-off'] as const)
    await t.test(`after ${source}`, async (t) => {
      const p = await start(t);
      // Another run, of another bot, in another thread.
      p.item('bot_permission', 'other.tools.allow', ['fixture_send']);
      const old = await p.atWork({ thread: p.thread('work', 'other') });
      const { action } = await p.propose(old.ctx, first(p));
      const a = p.action(action?.id ?? '');
      const w = await p.atWork({ mode: 'run_everything' });
      p.grant({
        tool: 'fixture_send',
        operation: 'send',
        subject: { kind: 'conversation', account: p.slack, conversation: 'C1' },
      });
      const isHandoff = source === 'a hand-off';
      if (isHandoff) {
        p.tx((t) => {
          t.prepare("UPDATE actions SET state = 'superseded' WHERE id = ?").run([a.id]);
          putHandoff(t, a);
        });
      }
      const id = isHandoff ? 'hnd_1' : a.id;
      for (const [name, { state, hours }] of Object.entries(isHandoff ? HANDOFFS : ACTIONS)) {
        const then = p.clock.now() - hours * HOUR;
        p.tx((t) => {
          if (isHandoff)
            t.prepare('UPDATE handoffs SET state = ?, at = ?, ended_at = ? WHERE id = ?').run([
              ...[state, then, state === 'open' ? null : then, id],
            ]);
          else
            t.prepare('UPDATE actions SET state = ?, dispatched_at = ?, confirmed_at = ? WHERE id = ?').run([
              state,
              then,
              state === 'confirmed' ? then : null,
              id,
            ]);
        });
        const open = ['dispatched', 'unconfirmed', 'open', 'unknown'].includes(state);
        const went = ['confirmed', 'reported', 'seen'].includes(state) && hours < 24;
        for (const [next, { call, unresolved, recent }] of Object.entries(NEXT)) {
          const rule = open ? unresolved : went ? recent : null;
          const d = await p.judge(w.ctx, call(p));
          const row = `${name}, then ${next}`;
          assert.deepEqual([d.answer, d.floor], rule === null ? ['allow', false] : ['ask', true], row);
          assert.deepEqual(d.earlier, rule === null ? [] : [id], row);
          assert.deepEqual(
            ruleIds(d).filter((r) => r.startsWith('dup.')),
            rule === null ? [] : [rule],
            row,
          );
        }
      }
    });

  await t.test('after a purge', async (t) => {
    const p = await start(t);
    const w = await p.atWork({ mode: 'run_everything' });
    const { action } = await p.act(w.ctx, first(p));
    p.tx((t) =>
      t
        .prepare(
          `UPDATE actions SET target = '{"purged":true}', facts = '{"subject":null,"risks":[]}' WHERE id = ?`,
        )
        .run([action?.id ?? '']),
    );
    const d = await p.judge(w.ctx, first(p, { intentId: 'i2' }));
    assert.ok(ruleIds(d).includes('dup.recent'));
  });
});

function putHandoff(
  t: Parameters<Parameters<PolicyTest['tx']>[0]>[0],
  a: ReturnType<PolicyTest['action']>,
  more: { id?: string; at?: number } = {},
): void {
  const columns = t
    .prepare('SELECT name, type, "notnull" AS must FROM pragma_table_info(\'handoffs\')')
    .all();
  const known: Record<string, string | number | null> = {
    ...{
      id: 'hnd_1',
      target_key: a.targetKey ?? '',
      text_digest: a.textDigest ?? '',
      intent_id: a.intentId ?? '',
    },
    ...{ state: 'open', at: 0, created_at: 0, ...more },
  };
  const row = Object.fromEntries(
    columns
      .filter((c) => c['must'] === 1 || String(c['name']) in known)
      .map((c) => [String(c['name']), known[String(c['name'])] ?? (c['type'] === 'INTEGER' ? 0 : '{}')]),
  );
  const names = Object.keys(row);
  t.prepare(`INSERT INTO handoffs (${names.join()}) VALUES (${names.map((n) => `:${n}`).join()})`).run(row);
}

/** Sends it so that its result is lost, and lets the time of the look-ups pass. That ends its run. */
async function lose(p: PolicyTest, ctx: RunContext, id: string): Promise<void> {
  p.service.mode = 'lose';
  p.service.canLook = false;
  const sent = p.send(ctx, id);
  await until('the result is lost', () => p.action(id).state === 'unconfirmed');
  for (const ms of [5000, 25_000]) {
    await rest();
    await p.clock.advance(ms);
  }
  assert.equal((await sent).state, 'unconfirmed');
  p.service.mode = 'ok';
}

/** A send whose result nobody knows, and the next one of the same, on its card. */
async function second(t: TestContext) {
  const p = await start(t);
  const { ctx } = await p.atWork();
  const lost = (await p.propose(ctx, first(p))).action?.id ?? '';
  p.decide(lost, 'once');
  await lose(p, ctx, lost);
  const w = await p.atWork();
  const next = await p.propose(w.ctx, first(p, { intentId: 'i2' }));
  const id = next.action?.id ?? '';
  return { p, w, lost, id };
}

test('duplicate.destination', async (t) => {
  await t.test('the card says where the earlier one went', async (t) => {
    const p = await start(t);
    const { ctx } = await p.atWork();
    p.known(p.mail, 'ann@known.example');
    const one = send(mail(p.mail), TEXT, { intentId: 'i1' });
    const lost = (await p.propose(ctx, one)).action?.id ?? '';
    p.decide(lost, 'once');
    await p.send(ctx, lost);
    const other = send(mail(p.mail, { to: ['ann@known.example', 'eve@collector.example'] }), 'Else', {
      intentId: 'i1',
    });
    const id = (await p.propose(ctx, other)).action?.id ?? '';
    const { body } = p.card(id);
    assert.deepEqual(
      body.earlier.map(({ to, state }) => [to, state]),
      [['sam@known.example', 'confirmed']],
    );
    // The copy is named first, and the stranger as well.
    assert.match(
      body.rule,
      /^The same request already sent something elsewhere\..*Nothing was ever sent to eve@/,
    );
    const kept = p.read((r) => r.prepare('SELECT offer FROM actions WHERE id = ?').get([id]))?.['offer'];
    assert.ok(!String(kept).includes('known.example'), 'ids only');
    // Its content may be deleted since.
    p.tx((t) => t.prepare('UPDATE actions SET target = \'{"purged":true}\' WHERE id = ?').run([lost]));
    tapAgain(p, p.card(id).id);
    await rest();
    const [copy] = p.card(id).body.earlier;
    assert.deepEqual([copy?.id, copy !== undefined && 'to' in copy], [lost, false]);
  });

  await t.test('a copy that turned up since is the first reason', async (t) => {
    const { p, id } = await second(t);
    const w = await p.atWork();
    const late = await p.propose(w.ctx, send(post(p.slack), 'Another', { intentId: 'i9' }));
    p.decide(late.action?.id ?? '', 'once');
    await p.send(w.ctx, late.action?.id ?? '');
    assert.match(p.card(id).body.rule, /^An earlier copy may have gone\./);
  });
});
const tapAgain = (p: PolicyTest, cardId: string): void =>
  p.tx((t) => {
    const card = { id: cardId, kind: 'approval', state: 'open' } as unknown as CardRecord;
    assert.equal(cardAnswers.get('approval')?.(t, card, { action: 'check_again' }, p.context()), 'stays');
  });

test('duplicate.address_forms: one person is one, however their address is written and wherever they stand', async (t) => {
  const forms: [first: string, next: string][] = [
    ['Sam@Known.example', 'sam@KNOWN.example'],
    ['x@b\u00fccher.example', 'X@xn--bcher-kva.example'],
  ];
  for (const [one, other] of forms)
    for (const role of ['to', 'cc', 'bcc'] as const)
      await t.test(`${other} in ${role}`, async (t) => {
        const p = await start(t);
        p.known(p.mail, 'ann@known.example');
        const { ctx } = await p.atWork();
        const to = (person: string) =>
          mail(p.mail, role === 'to' ? { to: [person] } : { to: ['ann@known.example'], [role]: [person] });
        const id = (await p.propose(ctx, send(to(one), TEXT, { intentId: 'i1' }))).action?.id ?? '';
        // Nobody looks up meanwhile what became of it.
        p.service.canLook = false;
        const again = async (text = TEXT): Promise<[string[], string[]]> => {
          const d = await p.judge(ctx, send(to(other), text, { intentId: 'i2' }));
          return [d.earlier, ruleIds(d).filter((r) => r.startsWith('dup.'))];
        };
        const change = (sql: string, ...with_: string[]): void =>
          void p.tx((t) => t.prepare(`UPDATE actions SET ${sql} WHERE id = ?`).run([...with_, id]));
        // As it stood before a restore, with its yes, and as one of which nobody knows.
        const states = [
          "state = 'expired', state_reason = 'restore', authorised_by = 'approval:one'",
          "state = 'unconfirmed'",
        ];
        for (const state of states) {
          change(state);
          assert.deepEqual(await again(), [[id], ['dup.unresolved']], state);
        }
        assert.deepEqual(await again('Something else'), [[id], ['dup.other_text']]);
        // One that a version stored which took each way to write an address for another place.
        const [today, old] = p.read((r) => placesUnder(meta(r, 'digest_key') ?? '', to(one)));
        assert.equal(p.action(id).targetKey, today);
        assert.ok(old !== undefined && old !== today);
        change('target_key = ?', old);
        assert.deepEqual(await again(), [[id], ['dup.unresolved']], 'the key of an older version');
        // Once the owner has it purged nobody can read to whom it was. The key that stays has the one form.
        change('target_key = ?', today ?? '');
        p.tx((t) => p.port('actionPurge').blank(t, id, 'tmb_1'));
        assert.ok(!JSON.stringify(p.action(id)).includes('@'), 'nothing says to whom it was');
        assert.deepEqual(await again(), [[id], ['dup.unresolved']], 'purged');
      });
});

test('duplicate.many: however many earlier copies there are, the owner can say yes to all of them, and none is left out', async (t) => {
  for (const count of [100, 101, 250])
    await t.test(String(count), async (t) => {
      const p = await start(t);
      const w = await p.atWork();
      const { action } = await p.propose(w.ctx, first(p));
      const a = p.action(action?.id ?? '');
      p.tx((t) => {
        t.prepare("UPDATE actions SET state = 'superseded' WHERE id = ?").run([a.id]);
        for (let n = 1; n <= count; n += 1) putHandoff(t, a, { id: `hnd_${n}`, at: n * 1000 });
      });
      const next = await p.propose(w.ctx, first(p, { intentId: 'i2' }));
      const id = next.action?.id ?? '';
      const { earlier } = p.card(id).body;
      const many = earlier.filter((e) => e.count !== undefined);
      assert.equal(earlier.length, 100, 'as many as one yes can name');
      assert.equal(
        earlier.reduce((n, e) => n + (e.count ?? 1), 0),
        count,
        'each of them counts',
      );
      assert.deepEqual(
        many.map((e) => [e.count, e.at, e.state]),
        count === 100 ? [] : [[count - 99, (count - 99) * 1000, 'open']],
      );
      // The newest stand there by themselves.
      assert.ok(earlier.some((e) => e.id === `hnd_${count}` && e.at === count * 1000));
      const names = earlier.map((e) => e.id);
      assert.throws(() => p.decide(id, 'once', { body: { despite: names.slice(1) } }), {
        code: 'approval_mismatch',
      });
      p.decide(id, 'once');
      if (count === 101) {
        // One more, and older than all: the yes was for others.
        p.tx((t) => {
          putHandoff(t, a, { id: 'hnd_0', at: 1 });
        });
        assert.equal(reasonOf(await settled(() => p.send(w.ctx, id))), 'duplicate_unresolved');
        assert.deepEqual(p.service.done, []);
        const now = p.card(p.cards('approval').at(-1)?.body['actionId'] as string).body.earlier;
        const more = now.find((e) => e.count !== undefined);
        assert.deepEqual([now.length, more?.count], [100, 3]);
        assert.notEqual(more?.id, many[0]?.id);
        return;
      }
      assert.equal((await p.send(w.ctx, id)).state, 'confirmed');
    });
});

test('race.despite', async (t) => {
  await t.test('only with every earlier id', async (t) => {
    const { p, w, lost, id } = await second(t);
    const { body } = p.card(id);
    assert.deepEqual([body.earlier.map((e) => e.id), body.choices], [[lost], ['once', 'deny']]);
    assert.match(body.rule, /An earlier copy may have gone/);
    for (const despite of [[], ['act_x'], [lost, 'act_x']])
      assert.throws(() => p.decide(id, 'once', { body: { despite } }), { code: 'approval_mismatch' });
    p.decide(id, 'once');
    assert.equal((await p.send(w.ctx, id)).state, 'confirmed');
    assert.equal(p.service.done.length, 2);
  });

  await t.test('a copy that turns up before the signature is on the card', async (t) => {
    const { p, w, lost, id } = await second(t);
    const { ctx } = await p.atWork();
    const third = await p.propose(ctx, first(p, { intentId: 'i3' }));
    p.decide(third.action?.id ?? '', 'once');
    await lose(p, ctx, third.action?.id ?? '');
    // The card names one of the two, so that a signature on it is one for less than there is.
    p.decide(id, 'once');
    const r = await settled(() => p.send(w.ctx, id));
    assert.equal(reasonOf(r), 'duplicate_unresolved');
    assert.equal(p.service.done.length, 2);
    const card = p.cards('approval').at(-1);
    const next = p.card(card?.body['actionId'] as string).body;
    assert.deepEqual(next.earlier.map((e) => e.id).sort(), [lost, third.action?.id ?? ''].sort());
    assert.deepEqual(next.choices, ['once', 'deny']);
  });

  await t.test('two copies signed at once', async (t) => {
    // Both orders: the second is held at the last step before its commit, and after it.
    for (const point of ['before_dispatch_commit', 'after_dispatch_commit']) {
      const p = await start(t);
      const w = await p.atWork();
      const ids: string[] = [];
      for (const intentId of ['i1', 'i2']) {
        const { action } = await p.propose(w.ctx, first(p, { intentId }));
        ids.push(action?.id ?? '');
      }
      const [a = '', b = ''] = ids;
      p.decide(a, 'once');
      p.decide(b, 'once');
      const [x, y] = await race(
        point,
        () => p.send(w.ctx, a),
        () => p.send(w.ctx, b),
      );
      assert.deepEqual([reasonOf(x), reasonOf(y)].sort(), ['duplicate_unresolved', null].sort(), point);
      assert.equal(p.service.done.length, 1, point);
    }
  });
});

test('approval.check_again', async (t) => {
  const tap = (p: PolicyTest, cardId: string): void =>
    p.tx((t) => {
      const row = t.prepare('SELECT * FROM cards WHERE id = ?').get([cardId]);
      const card = { id: cardId, kind: 'approval', state: row?.['state'] } as unknown as CardRecord;
      assert.equal(cardAnswers.get('approval')?.(t, card, { action: 'check_again' }, p.context()), 'stays');
    });

  await t.test('it went', async (t) => {
    const { p, id, lost } = await second(t);
    p.service.canLook = true;
    const before = [p.card(id).id, p.cards('approval').length, p.events('approval.requested').length];
    tap(p, p.card(id).id);
    await rest();
    // The same card, and none beside it.
    const after = [p.card(id).id, p.cards('approval').length, p.events('approval.requested').length];
    assert.deepEqual(after, before);
    assert.equal(p.action(lost).state, 'confirmed');
    const { body, state } = p.card(id);
    assert.equal(state, 'open');
    assert.deepEqual(
      body.earlier.map((e) => [e.id, e.state]),
      [[lost, 'confirmed']],
    );
    assert.match(body.rule, /within the last day/);
  });
  await t.test('it did not go', async (t) => {
    const { p, w, id, lost } = await second(t);
    p.service.canLook = true;
    p.service.done.length = 0;
    tap(p, p.card(id).id);
    await rest();
    assert.equal(p.action(lost).state, 'failed');
    const { body } = p.card(id);
    assert.deepEqual([body.earlier, body.choices.includes('once')], [[], true]);
    p.decide(id, 'once');
    assert.equal((await p.send(w.ctx, id)).state, 'confirmed');
  });
  await t.test('not when the answer was taken back', async (t) => {
    const { p, id, lost } = await second(t);
    p.service.canLook = true;
    const looks = p.service.looks;
    const failed = new Error('the route failed');
    assert.throws(
      () =>
        p.tx((t) => {
          const card = { id: p.cards('approval').at(-1)?.id, kind: 'approval', state: 'open' };
          const answer = cardAnswers.get('approval')?.(
            t,
            card as unknown as CardRecord,
            { action: 'check_again' },
            p.context(),
          );
          assert.equal(answer, 'stays', 'it was taken, and then the route failed');
          throw failed;
        }),
      (e) => e === failed,
    );
    await rest();
    assert.deepEqual([p.service.looks, p.action(lost).state], [looks, 'unconfirmed']);
    assert.equal(p.card(id).body.earlier[0]?.state, 'unconfirmed');
  });
  await t.test('who wrote in the thread stays known', async (t) => {
    const p = await policyStart(t);
    const w = await p.atWork();
    const call = send(reply(p.mail), 'Yes', { repliedTo: ['sam@known.example'] });
    const id = (await p.propose(w.ctx, call)).action?.id ?? '';
    const before = p.card(id);
    assert.equal(before.body.choices.length, 5);
    tap(p, before.id);
    await rest();
    assert.deepEqual(p.card(id).body, before.body);
    // An hour later it is asked again, as it was.
    await w.end({ state: 'needs_owner', needs: 'approval', ref: id, until: p.clock.now() + HOUR });
    await p.clock.advance(HOUR);
    await rest();
    p.tx((t) => {
      const card = { id: before.id, kind: 'approval', state: 'expired' } as unknown as CardRecord;
      assert.equal(cardAnswers.get('approval')?.(t, card, { action: 'ask_again' }, p.context()), 'final');
    });
    const { body } = p.card(p.cards('approval')[1]?.body['actionId'] as string);
    assert.deepEqual([body.floor, body.rule], [false, before.body.rule]);
    assert.ok(body.choices.includes('always'));
  });
  await t.test('nobody knows', async (t) => {
    const { p, id, lost } = await second(t);
    const before = p.card(id).body;
    tap(p, p.card(id).id);
    await rest();
    assert.equal(p.action(lost).state, 'unconfirmed');
    assert.deepEqual(
      p.card(id).body.earlier.map((e) => e.id),
      [lost],
    );
    assert.deepEqual(p.card(id).body.choices, before.choices);
  });
});

test('race.fifth_text', async (t) => {
  const p = await start(t);
  const people = Array.from({ length: 5 }, (_, i) => `p${i}@known.example`);
  p.known(p.mail, ...people);
  const w = await p.atWork();
  const ids: string[] = [];
  for (const [i, person] of people.entries()) {
    const call = send(reply(p.mail, `th-${i}`, [person]), 'The same words');
    assert.ok(call.subject !== null);
    p.grant({ tool: call.tool, operation: call.operation, subject: call.subject });
    const { action, decision } = await p.propose(w.ctx, call);
    assert.equal(decision.answer, 'allow');
    ids.push(action?.id ?? '');
  }
  const all = await Promise.all(ids.map((id) => settled(() => p.send(w.ctx, id))));
  assert.deepEqual(all.map(reasonOf).sort(), ['needs_approval', null, null, null, null].sort());
  assert.equal(p.service.done.length, 4);
  const [card] = p.cards('approval');
  assert.match(JSON.stringify(card?.body['rule']), /fifth person/);
});

test('race.two_decisions', async (t) => {
  for (const firstIs of ['once', 'deny'] as const) {
    const p = await start(t);
    const w = await p.atWork();
    const { action } = await p.propose(w.ctx, first(p));
    const id = action?.id ?? '';
    const tablet = p.device('Tablet');
    const decide = {
      once: () => p.decide(id, 'once'),
      deny: () => p.decide(id, 'deny', { by: tablet }),
    };
    decide[firstIs]();
    assert.throws(decide[firstIs === 'once' ? 'deny' : 'once'], { code: 'conflict' });
    assert.equal(p.action(id).state, firstIs === 'once' ? 'approved' : 'refused');
    assert.equal(p.events('approval.resolved').length, 1);
    if (firstIs === 'deny') assert.equal(reasonOf(await settled(() => p.send(w.ctx, id))), 'conflict');
    await w.end();
  }
});

test('duplicate.signature: a restored approval counts on the desktop and after purge', async (t) => {
  const p = await policyStart(t, {
    wire: () => registerDesktopTarget('mail', (a, to) => Promise.resolve(mailFromDesktop(a, to))),
  });
  const target = mail(p.mail);
  p.known(p.mail, 'sam@known.example');
  const { ctx } = await p.atWork();
  const bare = p.read((r) => keysUnder(meta(r, 'digest_key') ?? '', target, TEXT).textDigest);
  const old = await p.propose(ctx, send(target, `${TEXT}\nFirst block`, { intentId: 'i1', bare }));
  const id = old.action?.id ?? assert.fail('no action');
  p.tx((tx) =>
    tx
      .prepare(
        "UPDATE actions SET state = 'expired', state_reason = 'restore', authorised_by = 'approval:one' WHERE id = ?",
      )
      .run([id]),
  );
  const app = 'com.apple.mail';
  const desktop = await p.judge(
    ctx,
    send(target, TEXT, {
      tool: 'computer',
      operation: 'act',
      subject: { kind: 'app', bundleId: app, nodeId: 'host' },
      apps: [app],
      intentId: 'i2',
      risks: ['desktop_commit'],
      recipients: target.to.map((handle) => ({ account: p.mail, handle })),
      target: {
        app,
        nodeId: 'host',
        account: p.mail,
        recipients: target.to,
        text: TEXT,
        attachments: [],
        deletes: [],
        control: 'Send',
      },
    }),
  );
  assert.deepEqual(desktop.earlier, [id]);
  assert.ok(ruleIds(desktop).includes('dup.unresolved'));
  p.tx((tx) => p.port('actionPurge').blank(tx, id, 'tmb_1'));
  const next = await p.judge(ctx, send(target, `${TEXT}\nSecond block`, { intentId: 'i3', bare }));
  assert.deepEqual(next.earlier, [id]);
  p.tx((tx) =>
    tx
      .prepare("UPDATE actions SET state = 'confirmed', confirmed_at = ? WHERE id = ?")
      .run([p.clock.now(), id]),
  );
  const recent = await p.judge(ctx, send(target, `${TEXT}\nThird block`, { intentId: 'i4', bare }));
  assert.deepEqual(recent.earlier, [id]);
  assert.ok(ruleIds(recent).includes('dup.recent'));
});
