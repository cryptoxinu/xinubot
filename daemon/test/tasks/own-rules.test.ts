import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { sayApplied, sayKept, sayOwnAgain } from '../../src/tasks/teach/keepers.ts';
import { calls, decidesBy, says, teachDay } from '../support/teach-day.ts';

const BOTS = { eggbot: 'Dr. Eggbot', finch: 'Finch' };

/** The first bot and two more, which the owner has signed for. */
async function house(t: TestContext) {
  const makes = decidesBy(
    (words) => (words.startsWith('Make a bot') ? null : { as: 'bot_rule' }),
    (seen) => {
      const last = seen.blocks.at(-1);
      const slug = /Make a bot called (\w+)/.exec(last?.text ?? '')?.[1] as keyof typeof BOTS | undefined;
      if (slug === undefined) return says('All right.');
      const args = { slug, spaces: ['personal'], name: BOTS[slug], soul: 'It helps.\n', reason: 'Asked for' };
      return calls('tool_call', { op: 'call', name: 'bot_admin', operation: 'create', args });
    },
  );
  const d = await teachDay(t, { chat: makes });
  const talk = async (bot: string, space = 'personal'): Promise<string> => {
    const { thread } = await d.phone.change('POST', '/threads', { bot, space });
    return (thread as { id: string }).id;
  };
  const first = await talk('primary');
  for (const slug of Object.keys(BOTS)) {
    assert.equal(await d.ask(first, `Make a bot called ${slug}.`), 'needs_owner', d.lines.slice(-6).join(''));
    assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded');
  }
  return {
    ...{ d, first, talk },
    rules: (bot: string): string => d.file(`bots/${bot}/corrections.md`) ?? '',
    forAll: (): string => d.file('owner/STANDING.md') ?? '',
    /** The tap under "Dr. Eggbot keeps its own rule." */
    apply: async (thread: string): Promise<void> => {
      const kept = d.said(thread).receipts.find((x) => x.change === 'kept_own');
      const { version = '', messageId = '' } = kept ?? {};
      await d.phone.change('POST', '/rules/primary/apply', { version, messageId });
    },
  };
}

test('a rule for all bots leaves the own rule of a bot, says whose, and one tap gives it to them too', async (t) => {
  const { d, first, talk, rules, forAll, apply } = await house(t);
  const eggbot = await talk('eggbot');
  await d.ask(eggbot, 'Always answer in German.');
  await d.ask(eggbot, 'Never use emojis.');
  await d.ask(await talk('finch'), 'Always answer in detail.');

  await d.ask(first, 'All of you, always answer in Spanish.');
  // Finch has a rule of something else, and is not named. Nothing is asked.
  assert.match(d.said(first).text, /answer in Spanish\. Dr\. Eggbot keeps its own rule\.$/);
  assert.deepEqual(
    d.said(first).receipts.map((x) => x.change),
    ['rule', 'kept_own'],
  );
  assert.equal(d.question(first), null);
  assert.match(forAll(), /Spanish/);
  assert.match(rules('eggbot'), /German/);
  // The bot itself reads both, and which of them holds for it.
  await d.ask(eggbot, 'How are you?');
  const read = JSON.stringify(d.chats().at(-1));
  assert.match(read, /Spanish/);
  assert.match(read, /holds where a standing rule for all bots says otherwise:[^#]*answer in German/);

  await apply(first);
  assert.equal(d.said(first).text, 'Done. Dr. Eggbot goes by that rule too now.');
  assert.doesNotMatch(rules('eggbot'), /German/);
  assert.match(rules('eggbot'), /emojis/);
  assert.match(rules('finch'), /detail/);
  await d.ask(eggbot, 'And now?');
  // The conversation had begun with the older rule, so the news beside the message says that it is over.
  assert.match(JSON.stringify(d.chats().at(-1)), /No longer a rule of the owner: Always answer in German/);
});

test('in a conversation that goes on the news of a rule for all bots does not end the own one', async (t) => {
  const { d, first, talk } = await house(t);
  const eggbot = await talk('eggbot');
  await d.ask(eggbot, 'Always answer in German.');
  await d.ask(eggbot, 'How are you?');
  await d.ask(first, 'All of you, always answer in Spanish.');
  await d.ask(eggbot, 'And now?');
  assert.match(
    JSON.stringify(d.chats().at(-1)),
    /for all bots, in force now, except where a rule for you alone says otherwise: All of you, always answer in Spanish/,
  );
});

test('the tap is taken back by its own line, and by words together with the rule', async (t) => {
  const { d, first, talk, rules, forAll, apply } = await house(t);
  await d.ask(await talk('eggbot'), 'Always answer in German.');
  await d.ask(await talk('finch'), 'Always answer in French.');
  await d.ask(first, 'All of you, always answer in Spanish.');
  assert.match(d.said(first).text, /Dr\. Eggbot and Finch keep their own rules\.$/);
  const [line] = d.said(first).receipts;

  await apply(first);
  assert.doesNotMatch(rules('eggbot') + rules('finch'), /German|French/);
  const { version = '' } = d.said(first).receipts[0] ?? {};
  await d.phone.change('POST', '/rules/primary/undo', { version });
  assert.match(rules('eggbot'), /German/);
  assert.match(rules('finch'), /French/);
  assert.match(forAll(), /Spanish/);

  // What a bot was told after the rule for all is newer than it, and an old line does not touch it.
  await d.ask(await talk('eggbot'), 'Answer in Dutch from now on.');
  await d.phone.change('POST', '/rules/primary/apply', {
    ...{ version: line?.version ?? '', messageId: d.said(first).receipts.at(-1)?.messageId ?? own(first) },
  });
  assert.match(rules('eggbot'), /Dutch/);
  assert.doesNotMatch(rules('finch'), /French/);

  function own(thread: string): string {
    return String(
      d.rows("SELECT id FROM messages WHERE thread_id = ? AND role = 'owner' ORDER BY n DESC", thread)[0]?.[
        'id'
      ],
    );
  }
  await d.ask(first, 'Undo that.');
  assert.match(d.said(first).text, /Finch goes by its own rule again\./);
  assert.match(rules('finch'), /French/);
  assert.doesNotMatch(forAll(), /Spanish/);
  assert.match(rules('eggbot'), /Dutch/);
});

test('an old line gives nobody a rule that holds no more, and no other change passes for one', async (t) => {
  const { d, first, talk, rules, apply } = await house(t);
  await d.ask(await talk('eggbot'), 'Always answer in German.');
  await d.ask(first, 'All of you, always answer in Spanish.');
  const said = d.said(first).receipts;
  const { version = '' } = said[0] ?? {};
  const { messageId = '' } = said[1] ?? {};
  const put = (body: { version: string; messageId: string }): Promise<unknown> =>
    d.phone.change('POST', '/rules/primary/apply', body);
  await assert.rejects(put({ version, messageId: `msg_${'0'.repeat(26)}` }), { code: 'not_found' });
  await assert.rejects(put({ version: 'nothing', messageId }), { code: 'not_found' });
  await d.phone.change('POST', '/rules/primary/undo', { version });
  await assert.rejects(put({ version, messageId }), { code: 'conflict' });
  assert.match(rules('eggbot'), /German/);

  await d.ask(first, 'All of you, always answer in Spanish.');
  await apply(first);
  await assert.rejects(put({ version: d.said(first).receipts[0]?.version ?? '', messageId }), {
    code: 'not_found',
  });
});

test('own rules are said in a sentence that a person would say', () => {
  const bots = (...names: string[]) => names.map((name) => ({ slug: name.toLowerCase(), name }));
  assert.equal(sayKept(bots('Ada'), 'primary'), 'Ada keeps its own rule.');
  assert.equal(sayKept(bots('Ada', 'Me'), 'me'), 'Ada keeps its own rule, and I keep mine in another space.');
  assert.equal(sayKept(bots('Me'), 'me'), 'I keep my own rule in another space.');
  const many = bots('Ada', 'Bo', 'Cy', 'Di', 'Ed');
  assert.equal(sayKept(many, 'primary'), 'Ada, Bo, Cy and 2 more keep their own rules.');
  assert.equal(sayApplied(bots('Ada', 'Me'), 'me'), 'Ada and I go by that rule too now.');
  assert.equal(sayApplied(bots('Me'), 'me'), 'I go by that rule in every space now.');
  assert.equal(sayOwnAgain(bots('Ada', 'Bo')), 'Ada and Bo go by their own rules again.');
});
