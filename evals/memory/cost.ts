import type { ModelRequest } from '../../daemon/src/models/types.ts';
import { messageTokens, systemTokens, textTokens } from '../../daemon/src/prompt/estimate.ts';
import day from '../../daemon/test/scripts/day-chat.json' with { type: 'json' };
import prices from '../prices/normal-day.json' with { type: 'json' };
import { type After, evalLab, keep } from './lab.ts';
import type { Figure } from './measures.ts';

/** The most that the day may cost in hundredths of a cent: 0.04 dollars (06-verification.md, 4.13). */
const MOST = 400;

/** Counts the tokens of a text; the estimate of the product (R-072) or a real tokenizer. */
export type Count = (text: string) => Promise<number>;

export interface DayCost {
  dollars: number;
  requests: number;
  input: number;
  output: number;
  /** The messages of the day, and the rows that they left. */
  messages: number;
  rows: number;
}
/**
 * Memory's part of the normal day (`cost.day`): what its passes cost, as if nothing came from a cache. `count` is asked
 * for each part of every request and answer as it is sent.
 */
export async function dayCost(t: After, count: Count | null = null): Promise<DayCost> {
  const { expected, chatter } = keep();
  let [input, output, requests] = [0, 0, 0];
  const x = evalLab(t, {
    async *stream(r: ModelRequest) {
      const text = JSON.stringify(r.messages);
      const items = expected
        .filter((e) => text.includes(JSON.stringify(e.say).slice(1, -1)))
        .map((e) => ({
          ...{ kind: 'fact', by: 'owner', about: 'person', reason: null, due: null, sensitive: false },
          ...{ stance: 'affirmed', who: null, updates: null, span: e.say },
          ...{ subject: e.subject, predicate: e.predicate, value: e.value },
        }));
      const answer = JSON.stringify({ items });
      const schema = JSON.stringify(r.output);
      requests += 1;
      if (count === null) {
        input += systemTokens(r.system) + messageTokens(r.messages) + textTokens(schema);
        output += textTokens(answer);
      } else {
        const said = r.messages.flatMap((m) => m.content.map((c) => (c.type === 'text' ? c.text : '')));
        for (const part of [...r.system.map((s) => s.text), ...said, schema]) input += await count(part);
        output += await count(answer);
      }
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
  const price = prices.classes.background;
  const dollars = (input * price.input + output * price.output) / 1_000_000;
  return { dollars, requests, input, output, messages: n, rows: x.inForce().length };
}

export async function costFigures(t: After, count: Count | null): Promise<Figure[]> {
  const { dollars, requests, input, output, messages: n, rows } = await dayCost(t, count);
  const price = Math.ceil(dollars * 10_000);
  const by = count === null ? 'as the product estimates tokens' : 'with counted tokens';
  const spent = `${requests} requests, ${input} tokens in, ${output} out, ${dollars.toFixed(4)} dollars`;
  return [
    {
      ...{ name: `messages of the day that were read`, got: requests, of: n, bar: { min: n } },
      ...{ needs: 'code', misses: [] },
    },
    {
      ...{ name: 'rows that the day left', got: rows, of: n / 2, bar: { min: n / 4 } },
      ...{ needs: 'code', misses: [] },
    },
    {
      name: `price of the day in hundredths of a cent, ${by} (${spent})`,
      ...{ got: price, of: MOST, bar: { max: MOST }, needs: 'code', misses: [spent] },
    },
  ];
}
