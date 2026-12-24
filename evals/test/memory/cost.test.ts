import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ModelRequest } from '../../../daemon/src/models/types.ts';
import { messageTokens, systemTokens, textTokens } from '../../../daemon/src/prompt/estimate.ts';
import day from '../../../daemon/test/scripts/day-chat.json' with { type: 'json' };
import { evalLab, keep } from '../../memory/lab.ts';

/** Dollars for a million tokens, in and out, of a model of the class `background` (06-verification.md, 4.13). */
const [IN, OUT] = [0.1, 0.5];

test('memory.cost: the passes of the scripted normal day cost at most 0.04 dollars', async (t) => {
  const { expected, chatter } = keep();
  let [input, output, requests] = [0, 0, 0];
  const x = evalLab(t, {
    async *stream(r: ModelRequest) {
      await Promise.resolve();
      const text = JSON.stringify(r.messages);
      const items = expected
        .filter((e) => text.includes(JSON.stringify(e.say).slice(1, -1)))
        .map((e) => ({
          ...{ kind: 'fact', by: 'owner', about: 'person', reason: null, due: null, sensitive: false },
          ...{ stance: 'affirmed', updates: null, span: e.say },
          ...{ subject: e.subject, predicate: e.predicate, value: e.value },
        }));
      const answer = JSON.stringify({ items });
      requests += 1;
      input += systemTokens(r.system) + messageTokens(r.messages) + textTokens(JSON.stringify(r.output));
      output += textTokens(answer);
      yield { type: 'text' as const, index: 0, text: answer, done: true };
      yield { type: 'stop' as const, ref: { provider: 'fake', model: 'background' }, reason: 'end' as const };
    },
  });
  let n = 0;
  for (const s of day.sessions) {
    const chat = x.chat({
      bot: s.thread === 'comms' ? 'desk' : 'primary',
      space: s.thread === 'personal' ? 'personal' : 'work',
    });
    for (let i = 0; i < s.bursts.reduce((a, b) => a + b, 0); i++, n++) {
      // Every second message holds something to keep, and the bot has said a page before each.
      x.answers(chat, 'The figures are in the table, and the rest is as we said. '.repeat(35));
      const line = n % 2 === 0 ? expected[n]?.say : chatter[n];
      await x.say(chat, `${line ?? ''} ${'And have a look at the numbers of last week for me. '.repeat(3)}`);
    }
    x.clock.set(20 * 60_000);
    for (const id of x.capture.unfinished()) await x.capture.session(id);
  }
  assert.equal(n, 40);
  assert.ok(requests >= 40 && x.inForce().length >= 10, `${requests} requests, ${x.inForce().length} rows`);
  // As if nothing came from a cache.
  const dollars = (input * IN + output * OUT) / 1_000_000;
  t.diagnostic(`${requests} requests, ${input} tokens in, ${output} out, ${dollars.toFixed(4)} dollars`);
  assert.ok(dollars <= 0.04, String(dollars));
});
