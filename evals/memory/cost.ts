import type { ModelRequest } from '../../daemon/src/models/types.ts';
import { messageTokens, systemTokens, textTokens } from '../../daemon/src/prompt/estimate.ts';
import { isOver, item, namedIn, row, settledIn } from '../../daemon/test/support/capture-lab.ts';
import day from '../../daemon/test/scripts/day-chat.json' with { type: 'json' };
import prices from '../prices/normal-day.json' with { type: 'json' };
import { type After, evalLab, keep } from './lab.ts';
import type { Figure } from './measures.ts';

/**
 * What the owner changes that day of what they said earlier in it, in the place of a line of chatter. Of each the model is
 * asked once more whether the earlier one is over.
 */
const CHANGES = [
  { at: 11, say: 'The winter tyres are stored at Falk Garage now.', of: 8, value: 'Falk Garage' },
  { at: 17, say: 'Theo is in year five at school now.', of: 4, value: 'year five' },
  { at: 23, say: 'I run on Mondays and Fridays now.', of: 20, value: 'Mondays and Fridays' },
  { at: 37, say: 'I wear a medium in shirts now.', of: 34, value: 'medium' },
];
/** The most that the day may cost in hundredths of a cent: 0.04 dollars (06-verification.md, 4.13). */
const MOST = 400;

/** Counts the tokens of a text; the estimate of the product (R-072) or a real tokenizer. */
export type Count = (text: string) => Promise<number>;

export interface DayCost {
  dollars: number;
  /** Those that read a message, and those that ask about what it may have ended. */
  requests: number;
  questions: number;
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
  let [input, output, requests, questions] = [0, 0, 0, 0];
  const x = evalLab(t, {
    async *stream(r: ModelRequest) {
      const text = r.messages
        .flatMap((m) => m.content.map((c) => (c.type === 'text' ? c.text : '')))
        .join('\n');
      const over = settledIn(text, (_, words) => isOver(words));
      const kept = [
        ...expected.map((e) => ({ ...e, updates: null })),
        ...CHANGES.flatMap(({ of, ...c }) => {
          const e = expected[of];
          return e === undefined ? [] : [{ ...e, ...c, updates: row(e.value) }];
        }),
      ];
      const items = kept
        .filter((e) => text.includes(e.say))
        .map(({ say, subject, predicate, value, updates }) =>
          item({ subject, predicate, value, updates, span: say }),
        );
      const answer = JSON.stringify(over ?? { items: namedIn(text, items) });
      const schema = JSON.stringify(r.output);
      if (over === null) requests += 1;
      else questions += 1;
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
      const change = CHANGES.find((c) => c.at === n)?.say;
      const line = change ?? (n % 2 === 0 ? expected[n]?.say : chatter[n]);
      await x.say(chat, `${line ?? ''} ${'And have a look at the numbers of last week for me. '.repeat(3)}`);
    }
    x.clock.set(20 * 60_000);
    for (const id of x.capture.unfinished()) await x.capture.session(id);
  }
  const price = prices.classes.background;
  const dollars = (input * price.input + output * price.output) / 1_000_000;
  return { dollars, requests, questions, input, output, messages: n, rows: x.inForce().length };
}

export async function costFigures(t: After, count: Count | null): Promise<Figure[]> {
  const { dollars, requests, questions, input, output, messages: n, rows } = await dayCost(t, count);
  const price = Math.ceil(dollars * 10_000);
  const by = count === null ? 'as the product estimates tokens' : 'with counted tokens';
  const spent = `${requests} readings and ${questions} questions, ${input} tokens in, ${output} out, ${dollars.toFixed(4)} dollars`;
  return [
    {
      ...{ name: `messages of the day that were read`, got: requests, of: n, bar: { min: n } },
      ...{ needs: 'code', misses: [] },
    },
    {
      ...{ name: 'changes of the day that were asked about', got: questions, of: CHANGES.length },
      ...{ bar: { min: CHANGES.length }, needs: 'code', misses: [] },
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
