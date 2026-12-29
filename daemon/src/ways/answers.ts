import type { QuestionCard } from '@xinu/proto';
import type { Key, Sign } from './types.ts';

/** An option that they passed over is no refusal, and still says something. */
const PASSED = 0.5;

const CURRENCIES: Readonly<Record<string, string>> = {
  ...{ '€': 'eur', eur: 'eur', euro: 'eur', euros: 'eur', $: 'usd', usd: 'usd', dollars: 'usd' },
  ...{ '£': 'gbp', gbp: 'gbp', pounds: 'gbp', chf: 'chf' },
};
const COIN = '[€$£]|(?:eur|euros?|usd|dollars|gbp|pounds|chf)(?![a-z])';
const PRICE = new RegExp(`(${COIN})\\s?(\\d[\\d.,]*)|(\\d[\\d.,]*)\\s?(${COIN})`, 'gi');
/** "1,299.50" and "1.299,50" are the same amount. */
function numberIn(written: string): number {
  const plain = written.replace(/[.,]+$/, '');
  const cents = /[.,](\d{1,2})$/.exec(plain);
  const whole = (cents === null ? plain : plain.slice(0, -cents[0].length)).replace(/[.,]/g, '');
  return Number(`${whole}.${cents?.[1] ?? '0'}`);
}
export function pricesIn(words: string): { n: number; currency: string }[] {
  return [...words.matchAll(PRICE)].flatMap(([, before, a, b, after]) => {
    const currency = CURRENCIES[(before ?? after ?? '').toLowerCase()];
    const n = numberIn(a ?? b ?? '');
    return currency === undefined || !Number.isFinite(n) ? [] : [{ n, currency }];
  });
}
const CLOCK = /(?<![\d.:])(\d{1,2})(?:[:.](\d{2}))?\s?(am|pm)(?!\w)|(?<![\d.:])(\d{1,2}):(\d{2})(?![\d:])/i;
function clockIn(words: string): number | null {
  const [, h12, m12 = '0', half, h24, m24 = '0'] = CLOCK.exec(words) ?? [];
  const minutes = h12 === undefined ? Number(m24) : Number(m12);
  if (minutes > 59) return null;
  if (h12 !== undefined) return (Number(h12) % 12) * 60 + (half?.toLowerCase() === 'pm' ? 720 : 0) + minutes;
  return h24 === undefined || Number(h24) > 23 ? null : Number(h24) * 60 + minutes;
}
const MEETS = /\b(?:meet|meeting|call|appointment|event|invit\w+|slot|calendar)\b/i;
/** "No problem" is a yes that begins with a no. */
const GLADLY = /^\s*(?:no|not a) (?:problem|worries|worry|objections?|issue)\b[\s,.!:;–-]*/i;
const YES =
  /^\s*(?:yes|yeah|yep|ok|okay|sure|fine|please do|do it|go ahead|book it|buy it|order it|take it)\b/i;
const NO = /^\s*(?:no|nope|don't|do not|not now|leave it|skip)\b/i;
/** After the first word it goes on to say the other thing, or half of it: "no, book it", "yes, but not at that price". */
const TURNS_TO_YES =
  /(?<!don't |do not |never |not )\b(?:(?:book|buy|order|take|do) (?:it|this|that|one)|go ahead)\b/i;
const TURNS_TO_NO = /\b(?:but|not|don't|only if|unless|except)\b/i;
/** Whether an answer agrees. Null: it says neither, or both. */
export function agrees(answer: string): 'yes' | 'no' | null {
  const rest = answer.replace(GLADLY, '');
  if (rest !== answer) return TURNS_TO_NO.test(rest) || NO.test(rest) ? null : 'yes';
  if (YES.test(answer)) return TURNS_TO_NO.test(answer) ? null : 'yes';
  if (NO.test(answer)) return TURNS_TO_YES.test(answer) ? null : 'no';
  return null;
}
/** To take something back is another matter than to take it: such an answer says nothing of prices or times. */
const TAKES_BACK = new RegExp(
  [
    '(?<!can |can still )\\bcancel(?:l?ed|l?ing|s)?\\b',
    '\\b(?:call(?:ing)? off|refund(?:s|ed|ing)?|reimburs\\w*|unsubscrib\\w*|money back)\\b',
    '(?<!free )\\bcancellation\\b(?! (?:is (?:free|possible)|until|insurance|policy))',
    '\\b(?:return|send(?:ing)? back|give back|giving back)(?:s|ed|ing)? (?:it|them|this|that|these|those|the|your|my)\\b',
    '\\b(?:get|gets|pay|pays|paid|give|gives)\\b.{0,30}\\bback\\b',
  ].join('|'),
  'i',
);

/** What an answer on a question card says of prices, times and lengths. The words of the options are read by code alone. */
export function answerSigns(
  { prompt, options = [], answer }: Pick<QuestionCard, 'prompt' | 'options' | 'answer'>,
  by: Pick<Sign, 'at' | 'ref' | 'threadId'>,
): Sign[] {
  if (answer === undefined) return [];
  // "Cancel" on a button beside "Yes" is only a no.
  if ([prompt, ...options.filter((o) => pricesIn(o).length > 0)].some((x) => TAKES_BACK.test(x))) return [];
  const signs: Sign[] = [];
  const priced = options.map((o) => ({ o, prices: pricesIn(o) })).filter((x) => x.prices.length === 1);
  const chosen = priced.find((x) => x.o === answer)?.prices[0];
  const all = priced.flatMap((x) => x.prices).map((p) => p.n);
  const isOne = new Set(priced.map((x) => x.prices[0]?.currency)).size === 1;
  if (chosen !== undefined && isOne && new Set(all).size > 1) {
    const side = chosen.n === Math.min(...all) ? 'low' : chosen.n === Math.max(...all) ? 'high' : 'middle';
    signs.push({ key: { name: 'price' }, side, ...by });
  }
  const [asked, ...more] = pricesIn(prompt);
  const said = agrees(answer);
  if (asked !== undefined && more.length === 0 && said !== null)
    signs.push({ key: { name: 'amount', part: asked.currency }, side: said, n: asked.n, ...by });
  if (!MEETS.test(prompt)) return signs;
  const timed = options.flatMap((o) => ({ o, n: clockIn(o) })).filter((x) => x.n !== null);
  if (timed.length > 1 && timed.some((x) => x.o === answer))
    for (const { o, n } of timed)
      for (const name of ['start', 'end'] as const)
        signs.push({
          ...{ key: { name }, side: o === answer ? 'yes' : 'no', n: n ?? 0, ...by },
          ...(o === answer ? {} : { weight: PASSED }),
        });
  const long =
    /^\s*(\d{2,3})\s?min/i.exec(answer)?.[1] ?? (/^\s*(?:1|one|an) hour\b/i.test(answer) ? '60' : null);
  if (long !== null) signs.push({ key: { name: 'length' }, side: String(Number(long)), ...by });
  return signs;
}
