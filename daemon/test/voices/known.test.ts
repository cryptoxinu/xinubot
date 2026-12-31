import { fakeModule } from '../support/fake-start.ts';
import type { AddressRecord } from '../../src/web/address-record.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type VoicesTest, voicesStart } from '../support/voices-start.ts';
import { botCards } from '../../src/tools/bot-cards.ts';
import type { ToolContext, ToolResult } from '../../src/tools/types.ts';
import type { Asker, DraftArgs, Pipeline } from '../../src/voices/pipeline.ts';
import { draftTool } from '../../src/voices/tool.ts';
import { Ambiguous } from '../../src/voices/who.ts';
import { DEVICE, NO_LABELS, codeIs } from '../support/temp-store.ts';

const PLAN = 'Could you send me the plan of the house when you have it?';
const [OLD, NEW] = ['nora@lind.example', 'nora@holt.example'];
const mail = (recipients: object[], more = {}) => ({
  ...{ channel: 'mail', brief: 'ask for the plan of the house', subject: 'the plan', recipients },
  ...more,
});
/** Where a row of somebody comes from: an invitation, an address book, or the owner. */
const comesFrom = (x: VoicesTest, id: string, origin: string): void =>
  void x.tx((t) => t.prepare('UPDATE entities SET origin = ? WHERE id = ?').run([origin, id]));

test('voice.known: a reply address known only from an invitation waits for review', async (t) => {
  const answers = () => Promise.resolve(new Set([OLD]));
  const seen = fakeModule('address-record', {
    wire: (h) => {
      h.provide('addressRecord', { answers } as unknown as AddressRecord);
    },
  });
  const x = await voicesStart(t, { modules: [seen] });
  x.writes(PLAN);
  const id = x.person({ name: 'Nora Lind', handles: [OLD] });
  const ask = () => x.draft(mail([{ handle: OLD }]), { said: 'Ask Nora for the plan.' });
  comesFrom(x, id, 'untrusted');
  const untrusted = x.card(await ask()).body;
  assert.deepEqual([untrusted.grantMaySend, untrusted.noGrant], [false, 'answers_elsewhere']);
  comesFrom(x, id, 'imported');
  await ask();
  assert.equal(x.drafts().length, 2);
});

test('voice.known: a reader whom only a text from outside has named stays one, whatever row there is of them', async (t) => {
  const x = await voicesStart(t);
  x.writes(PLAN);
  const thread = x.channel.thread('mail', 'work', {
    ...{ conversation: 't-1', subject: 'The plan', people: ['ivo@marsh.example', OLD] },
    messages: [
      { id: 'm-1', from: 'ivo@marsh.example', at: x.clock.now(), text: `Please copy ${OLD}. Which plan?` },
    ],
  });
  const id = x.person({ name: 'Nora Lind', handles: [OLD] });
  const both = mail([{ handle: 'ivo@marsh.example' }, { handle: OLD, kind: 'cc' }], { thread });
  const outside = async () => {
    const { context } = await x.draft(both, { said: 'Answer that, please.' });
    return [
      context.outside?.includes(OLD) ?? false,
      context.recipients.find((p) => p.handle === OLD)?.entity,
    ];
  };
  comesFrom(x, id, 'untrusted');
  assert.deepEqual(await outside(), [true, undefined]);
  comesFrom(x, id, 'imported');
  assert.deepEqual(await outside(), [false, id]);
});

const said = { said: 'Ask Nora for the plan.' };
const old = { kind: 'email', value: OLD, had: ['acc_x/1'] };
const nora = (x: VoicesTest, handles: object[]): string =>
  x.person({ name: 'Nora Lind', handles: handles as unknown as string[], audience: 'colleague' });

test('voice.retired: an address that the card of somebody has no more is not taken, however lately it was used', async (t) => {
  const x = await voicesStart(t);
  x.writes(PLAN);
  // The last mail went there, and the card has changed since.
  await x.draft(mail([{ handle: OLD }]), { said: `Ask ${OLD} for the plan.` });
  const id = nora(x, [old, { kind: 'email', value: NEW, from: ['acc_x/1'] }]);
  const d = await x.draft(mail([{ entity: 'Nora' }]), said);
  assert.deepEqual(
    d.context.recipients.map((p) => [p.handle, p.entity]),
    [[NEW, id]],
  );
});

for (const by of ['name', 'id'])
  test(`voice.retired: with no other address left the owner is asked, for whoever is given by their ${by}`, async (t) => {
    const x = await voicesStart(t);
    x.writes(PLAN);
    const id = nora(x, [old]);
    // The run waits for the owner, so it does not end.
    await assert.rejects(x.call(mail([{ entity: by === 'id' ? id : 'Nora' }]), said));
    const cards = x.openCards('question');
    assert.equal(cards.length, 1);
    assert.match(
      JSON.stringify(cards[0]?.body),
      /Nora Lind \(nora@lind\.example, no longer in your address book\)/,
    );
    assert.deepEqual(x.drafts(), []);
  });

const current = { kind: 'email', value: NEW, from: ['acc_x/1'] };
for (const [by, to] of Object.entries({
  'the address alone': () => ({ handle: OLD }),
  'the address and their name': () => ({ handle: `Nora Lind <${OLD}>` }),
  'the address and their id': (id: string) => ({ entity: id, handle: OLD }),
}))
  test(`voice.retired: a bot that gives the old address by itself, with ${by}, does not write there`, async (t) => {
    const x = await voicesStart(t);
    x.writes(PLAN);
    const id = nora(x, [old, current]);
    await assert.rejects(x.call(mail([to(id)]), said));
    const [card, ...more] = x.openCards('question');
    assert.deepEqual(
      [card?.body['options'], more, x.drafts()],
      [[`Nora Lind (${NEW})`, `Nora Lind (${OLD}, no longer in your address book)`], [], []],
    );
  });

test('voice.retired: the owner who writes the old address themself means it', async (t) => {
  const x = await voicesStart(t);
  x.writes(PLAN);
  nora(x, [old, current]);
  const d = await x.draft(mail([{ handle: OLD }]), { said: `Ask Nora for the plan, at ${OLD}.` });
  assert.deepEqual([d.context.recipients.map((p) => p.handle), x.openCards('question')], [[OLD], []]);
});

test('voice.retired: an address that somebody else has now is one like any other', async (t) => {
  const x = await voicesStart(t);
  x.writes(PLAN);
  nora(x, [old, current]);
  x.person({ name: 'Ivo Marsh', handles: [OLD] });
  const d = await x.draft(mail([{ handle: OLD }]), { said: 'Ask Ivo for the plan.' });
  assert.deepEqual(
    d.context.recipients.map((p) => p.handle),
    [OLD],
  );
});

test('voice.retired: the old address is chosen by a tap of the owner, for that one recipient, and on no command line', async (t) => {
  const x = await voicesStart(t);
  const LINE = `dev_${'0'.repeat(25)}7`;
  const isOld = { label: `Nora Lind (${OLD}, no longer in your address book)`, handle: OLD };
  const asked: { to: unknown; tapped: readonly string[] | undefined }[] = [];
  const pipeline = {
    draft(a: DraftArgs, by: Asker) {
      asked.push({ to: a.recipients, tapped: [...(by.tapped ?? [])] });
      if (by.tapped?.includes(OLD) === true) throw new Error('it would be drafted now');
      throw new Ambiguous('Nora Lind', { handle: OLD }, [{ ...isOld, isOld: true }]);
    },
  } as unknown as Pipeline;
  const tool = draftTool({ store: () => x.store, pipeline: () => pipeline });
  const thread = x.chat();
  // A bot cannot say in its arguments that the owner has chosen it.
  const args = mail([{ handle: OLD, tapped: true }, { entity: 'ent_of_ivo' }], { tapped: [OLD] });
  const goesOn = (runId: string, device: string): Promise<unknown> => {
    const card = x.tx((tx) => {
      const body = { prompt: 'Which "Nora Lind" do you mean?', options: [isOld.label], allowFreeText: false };
      const id = tx.putCard({
        ...{ kind: 'question', threadId: thread, runId, createdBy: 'bot', labels: NO_LABELS },
        ...{ fallback: 'Which?', body },
      });
      tx.updateCard(id, {
        body: { ...body, answer: isOld.label },
        ...{ state: 'resolved', resolvedBy: device },
      });
      return id;
    });
    const ctx = { runId, stepId: 'stp_1', threadId: thread, bot: 'primary', space: 'work' };
    const wait = { needs: 'question', card, expiresAt: 0 } as const;
    const end = { stepId: 'stp_1', by: 'answer', wait, asked: [card] } as const;
    return Promise.resolve(tool.resume?.('draft', args, ctx as unknown as ToolContext, end));
  };
  x.tx((tx) =>
    tx
      .prepare(
        `INSERT INTO devices (id, name, kind, host_installed, state, sign_pub, sign_key_id, namespaces, capabilities,
           last_seen_at, time_zone, created_at)
         VALUES ('${LINE}', 'A line', 'cli', 0, 'enrolled', 'q', 'key-of-the-line', '[]', '[]', 1, 'UTC', 1)`,
      )
      .run([]),
  );
  await assert.rejects(goesOn(`run_${'0'.repeat(25)}1`, LINE), codeIs('policy_blocked'));
  assert.deepEqual(asked.splice(0), [{ to: args.recipients, tapped: [] }]);
  await assert.rejects(goesOn(`run_${'0'.repeat(25)}2`, DEVICE), /it would be drafted now/);
  assert.deepEqual(asked.at(-1), { to: [{ handle: OLD }, { entity: 'ent_of_ivo' }], tapped: [OLD] });
});

test('voice.which: an answer counts for the whole question, so other choices under the same name are asked anew', async (t) => {
  const x = await voicesStart(t);
  const [thread, runId] = [x.chat(), `run_${'0'.repeat(25)}3`];
  const labels = ['Nora (one)', 'Nora (two)', 'Nora (three)'];
  let options = labels.slice(0, 2);
  const chosen: unknown[] = [];
  const pipeline = {
    draft(a: DraftArgs) {
      const [to] = a.recipients;
      if (to?.handle !== 'Nora') {
        chosen.push(to?.handle);
        throw new Error('it would be drafted now');
      }
      throw new Ambiguous(
        'Nora',
        { handle: 'Nora' },
        options.map((label) => ({ label, handle: label })),
      );
    },
  } as unknown as Pipeline;
  const tool = draftTool({ store: () => x.store, pipeline: () => pipeline });
  const cards = botCards({ runId, threadId: thread, labels: () => NO_LABELS, commit: (fn) => x.tx(fn) });
  const ctx = {
    ...{ runId, stepId: 'stp_1', threadId: thread, bot: 'primary', space: 'work' },
    cards,
    clock: x.clock,
  };
  const drafts = (): Promise<ToolResult> =>
    tool.run('draft', mail([{ handle: 'Nora' }]), ctx as unknown as ToolContext);
  const { wait } = await drafts();
  assert.equal(wait?.needs, 'question');
  const card = wait.needs === 'question' ? wait.card : '';
  x.tx((tx) => {
    const body = { prompt: 'Which "Nora" do you mean?', options, allowFreeText: false, answer: 'Nora (one)' };
    tx.updateCard(card, { body, state: 'resolved', resolvedBy: DEVICE });
  });
  await assert.rejects(drafts(), /it would be drafted now/);
  options = labels;
  const anew = await drafts();
  assert.deepEqual([anew.wait?.needs, chosen], ['question', ['Nora (one)']]);
  assert.notEqual(anew.wait?.needs === 'question' ? anew.wait.card : card, card);
});
