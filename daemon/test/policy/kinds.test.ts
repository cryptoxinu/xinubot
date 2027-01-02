import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { registerFloor } from '../../src/policy/index.ts';
import { term } from '../../src/policy/asks.ts';
import { type Audience, RECIPIENT_KINDS, type RecipientKind } from '../../src/policy/types.ts';
import { type Call, mail, post, reply, send } from '../fakes/fixture-tools.ts';
import { audience, turnOn, wireAccess } from '../support/full-access.ts';
import { TAINTED } from '../support/policy-start.ts';
import { type Table, other, ruleIds, table } from '../support/policy-table.ts';

const KNOWN = 'sam@known.example';
const ALSO = 'kim@known.example';
const NEW = 'new@else.example';

/** An event, an invitation or a page: an effect whose connector says who gets it. */
const reaches = (o: Partial<Audience>, more: Partial<Call> = {}): Call =>
  other({ target: { path: '/thing', audience: audience(o) }, ...more });
/** A draft that passed its check. */
const drafted = (target: Parameters<typeof send>[0], text?: string, more: Partial<Call> = {}): Call =>
  send(target, text, { draftHolds: true, ...more });

async function access(t: TestContext, kinds: readonly RecipientKind[] = []): Promise<Table> {
  const x = await table(t, {
    wire(h) {
      wireAccess(h);
      registerFloor('fixture_other', 'do', null, (a) => {
        const { recipients = [], group = false } = (a.target['audience'] ?? {}) as Partial<Audience>;
        return [
          ...(recipients.length > 1 ? [term('several_people')] : []),
          ...(group ? [term('group')] : []),
          ...(a.target['invites'] === true ? [term('invitation')] : []),
        ];
      });
    },
  });
  x.p.known(x.p.mail, ALSO);
  turnOn(x.p, kinds);
  return x;
}
const at = (x: Table, ...handles: string[]): Audience['recipients'] =>
  handles.map((handle) => ({ account: x.p.mail, handle }));

test('kinds.table: each kind goes out unshown when the owner chose "send" for it, and asks at "show"', async (t) => {
  const cases: Record<RecipientKind, (x: Table) => Call> = {
    known: (x) => reaches({ recipients: at(x, KNOWN) }),
    wrote_first: (x) => reaches({ recipients: at(x, NEW), author: { handle: NEW, verified: true } }),
    new: (x) => reaches({ recipients: at(x, NEW) }),
    group: (x) => reaches({ recipients: at(x, KNOWN, ALSO), group: true }),
    public: () => reaches({ public: true }),
    site: () => reaches({ site: 'https://shop.example' }),
  };
  await t.test('every kind at "show"', async (t) => {
    const x = await access(t);
    for (const kind of RECIPIENT_KINDS) {
      const d = await x.judge(cases[kind](x), undefined, { mode: 'run_everything' });
      assert.equal(d.answer, 'ask', kind);
      assert.ok(ruleIds(d).includes(`full_access.show.kind.${kind}`), ruleIds(d).join());
    }
  });
  await t.test('every kind at "send", attended or not', async (t) => {
    const x = await access(t, RECIPIENT_KINDS);
    for (const kind of RECIPIENT_KINDS)
      for (const run of [{}, { attended: 0, source: 'automation' }]) {
        const d = await x.judge(cases[kind](x), undefined, run);
        assert.deepEqual([d.answer, ruleIds(d)], ['allow', [`full_access.send.${kind}`]], kind);
      }
  });
  await t.test('only that kind', async (t) => {
    const x = await access(t);
    for (const chosen of RECIPIENT_KINDS) {
      for (const k of RECIPIENT_KINDS) x.p.item('thing_setting', `send.${k}`, k === chosen ? 'send' : null);
      for (const kind of RECIPIENT_KINDS)
        assert.equal((await x.judge(cases[kind](x))).answer, kind === chosen ? 'allow' : 'ask', kind);
    }
  });
});

test('kinds.people: each of them counts, and what else speaks against it stays', async (t) => {
  const x = await access(t, ['known']);
  const answer = async (call: Call, labels?: Parameters<Table['judge']>[1]): Promise<[string, string[]]> => {
    const d = await x.judge(call, labels);
    return [d.answer, ruleIds(d)];
  };
  await t.test(
    'an event with two people the owner has written to; one more person; one to nobody',
    async () => {
      const two = at(x, KNOWN, ALSO);
      const moved = { path: '/event', audience: audience({ recipients: two }), invites: true };
      // Only a permission that names these people answers an invitation (R-608).
      const [moves, why] = await answer(other({ target: moved }));
      assert.deepEqual([moves, why.includes('floor.invitation')], ['ask', true]);
      const added = { ...moved, audience: audience({ recipients: [...two, ...at(x, NEW)] }) };
      const [asked, rules] = await answer(other({ target: added }));
      assert.equal(asked, 'ask');
      assert.ok(rules.includes('floor.several_people') && rules.includes('floor.invitation'), rules.join());
      assert.equal((await answer(reaches({})))[0], 'ask', 'nobody could say whom it reaches');
    },
  );
  await t.test('a mail to two known people; to a known and a new one; an answer', async () => {
    const to = (...people: string[]): Call => drafted(mail(x.p.mail, { to: people }));
    assert.deepEqual(await answer(to(KNOWN, ALSO)), ['allow', ['full_access.send.known']]);
    const [asked, rules] = await answer(to(KNOWN, NEW));
    assert.deepEqual([asked, rules], ['ask', ['floor.first_contact', 'full_access.show.kind.new']]);
    assert.equal((await answer(drafted(reply(x.p.mail))))[0], 'allow');
  });
  await t.test('a hidden copy to somebody new', async () => {
    assert.equal((await answer(drafted(mail(x.p.mail, { bcc: [NEW] }))))[0], 'ask');
  });
  await t.test('a draft whose check did not pass, and one of which nobody says it', async () => {
    const call = send(mail(x.p.mail));
    assert.deepEqual(await answer(call), ['ask', ['full_access.show.draft']]);
    assert.equal((await answer({ ...call, draftHolds: false }))[0], 'ask');
  });
  await t.test('a channel is a group, a direct talk is a person', async () => {
    x.p.known(x.p.slack, 'D1');
    assert.equal((await answer(drafted(post(x.p.slack, 'D1'))))[0], 'allow');
    assert.deepEqual(await answer(drafted(post(x.p.slack, 'C1'))), ['ask', ['full_access.show.kind.group']]);
  });
  await t.test('a condition that no choice meets', async () => {
    const [asked, rules] = await answer(
      reaches({ recipients: at(x, KNOWN) }, { risks: ['install_extension'] }),
    );
    assert.deepEqual([asked, rules.includes('floor.install_extension')], ['ask', true]);
    x.p.item('thing_setting', '*/*/fixture_other.do', 'always_ask');
    assert.equal((await answer(reaches({ recipients: at(x, KNOWN) })))[0], 'ask');
    x.p.item('thing_setting', '*/*/fixture_other.do', null);
  });
  await t.test('text from outside in the context', async () => {
    const [asked, rules] = await answer(reaches({ recipients: at(x, KNOWN) }), TAINTED);
    assert.deepEqual([asked, rules.includes('tight.untrusted')], ['ask', true]);
  });
  await t.test('an operation that nobody signed for', async () => {
    const call = other({ operation: 'undo', target: { path: '/x' } });
    assert.deepEqual(await answer(call), ['ask', ['mode.ask']]);
  });
  await t.test('a verified author counts for nobody else, and an unverified one for nobody', async () => {
    x.p.item('thing_setting', 'send.wrote_first', 'send');
    const from = (handle: string, verified: boolean): Call =>
      reaches({ recipients: at(x, NEW), author: { handle, verified } });
    assert.equal((await answer(from(NEW, true)))[0], 'allow');
    assert.equal((await answer(from(NEW, false)))[0], 'ask');
    assert.equal((await answer(from('other@else.example', true)))[0], 'ask');
  });
});

test('kinds.same_text: the choice does not meet the count', async (t) => {
  const people = Array.from({ length: 5 }, (_, i) => `p${i}@known.example`);
  const x = await access(t, ['known']);
  x.p.known(x.p.mail, ...people);
  for (const [i, who] of people.entries()) {
    const call = drafted(mail(x.p.mail, { to: [who] }), 'The same words');
    if (i < 4) assert.equal((await x.p.act(x.w.ctx, call)).action?.state, 'confirmed');
    else {
      const d = await x.p.judge(x.w.ctx, call);
      assert.deepEqual([d.answer, ruleIds(d).includes('floor.same_text')], ['ask', true]);
    }
  }
});

test('kinds.text: a text needs a signed yes for that person, whatever the choice', async (t) => {
  const x = await access(t, ['known']);
  x.p.known(x.p.texts, '+14155550142');
  const text = drafted({
    ...{ channel: 'text', account: x.p.texts, chat: 'chat-1', participants: ['+14155550142'] },
    ...{ membersDigest: 'm', attachments: [] },
  });
  const asked = await x.judge(text);
  assert.deepEqual([asked.answer, ruleIds(asked)], ['ask', ['full_access.show.text']]);
  const subject = { kind: 'contact' as const, account: x.p.texts, handle: '+14155550142' };
  x.p.grant({ tool: 'fixture_send', operation: 'send', subject });
  assert.equal((await x.judge(text)).answer, 'allow');
});
