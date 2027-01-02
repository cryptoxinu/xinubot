import type { JsonObject } from '@xinu/proto';
import type { Client } from '../client.ts';
import { type Output, when } from '../io.ts';

interface Used {
  requests: number;
  tokens: number;
  costMicro: number;
}
interface Counted {
  left: number;
  of?: number;
}
interface SignIn {
  provider: string;
  label: string;
  state: string;
  paidBy: 'request' | 'plan';
  freeAt?: number;
  left: 'unknown' | Record<string, Counted>;
  today: Used;
  month: Used;
}

const number = (n: number): string => n.toLocaleString('en-US');
const dollars = (micro: number): string => `$${(micro / 1_000_000).toFixed(2)}`;
const share = ({ left, of }: Counted, words: (n: number) => string): string =>
  of === undefined ? words(left) : `${words(left)} of ${words(of)}`;
const LEFT: Record<string, (c: Counted) => string> = {
  tokens: (c) => `${share(c, number)} tokens`,
  requests: (c) => `${share(c, number)} requests`,
  creditMicro: (c) => `${share(c, dollars)} of its credit`,
  sharedCreditMicro: (c) => `${share(c, dollars)} of the credit of its provider`,
};

/** What is not known is said, and is no 0. */
function leftOf({ left }: SignIn): string {
  if (left === 'unknown') return 'what is left is unknown';
  const known = Object.entries(left).map(([what, c]) => LEFT[what]?.(c) ?? `${number(c.left)} ${what}`);
  return `${known.join(' and ')} left`;
}
/** A plan is not paid by the request, so nothing is told of money there. */
const used = ({ requests, tokens, costMicro }: Used, paidBy: SignIn['paidBy']): string =>
  [
    `${number(requests)} ${requests === 1 ? 'request' : 'requests'}`,
    `${number(tokens)} tokens`,
    ...(paidBy === 'plan' ? [] : [dollars(costMicro)]),
  ].join(', ');

/** Which model answers, in one thread or by default, why, and what each sign-in has left. It changes nothing (R-264). */
export async function model(client: Client, out: Output, thread?: string): Promise<void> {
  const place = thread === undefined ? 'scope=everyone' : `scope=thread&id=${encodeURIComponent(thread)}`;
  const { resolved } = await client.get<{ resolved: JsonObject & { why: string } }>(
    `/models/choice?role=talk&${place}`,
  );
  out.put({ model: resolved }, resolved.why);
  const { profiles } = await client.get<{ profiles: SignIn[] }>('/models/usage');
  for (const p of profiles) {
    const facts = [
      `${p.label} (${p.provider}): ${p.state.replaceAll('_', ' ')}`,
      ...(p.freeAt === undefined ? [] : [`free again ${when(p.freeAt)}`]),
      leftOf(p),
      `today ${used(p.today, p.paidBy)}`,
      `this month ${used(p.month, p.paidBy)}`,
    ];
    out.put({ signIn: p }, facts.join('; '));
  }
}
