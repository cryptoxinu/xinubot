import type {
  CanonicalMessage,
  ModelInfo,
  SystemBlock,
  TokenUsage,
  ToolSchema,
} from '../../../daemon/src/models/types.ts';
import type { Turn } from '../../../daemon/test/support/scripted-provider/script.ts';
import { Incomplete, type Try, codeOf, collect, kept, said, textOf } from './cases.ts';

/** `07-contracts.md`, section 11, "Cache-share gate". */
export const SHARE_GATE = 0.7;
const TURNS = 10;
const NO_COUNT: TokenUsage = { input: 0, cachedRead: 0, cacheWrite: 0, output: 0, units: {} };

/** `unknown`: the provider never said how many tokens came from its cache. Zero is a count. */
export type Verdict = 'pass' | 'fail' | 'unknown';
/** The first two turns fill the cache. A count that is missing beside others is a zero, which some leave out. */
export function verdictOf(shares: (number | null)[]): Verdict {
  if (shares.every((s) => s === null)) return 'unknown';
  return shares.slice(2).every((s) => (s ?? 0) >= SHARE_GATE) ? 'pass' : 'fail';
}

/** Whether every turn that the study owes is in it, and its verdict is the one that its numbers give. */
export function wholeStudy(s: CacheStudy, quietMinutes: readonly number[]): boolean {
  const rested = quietMinutes.every((m) => s.quiet[quietName(m)] !== undefined);
  const turns = s.shares.length === TURNS && s.changed.length === 2 && s.prefixTokens > 0;
  return turns && rested && s.verdict === verdictOf(s.shares);
}
const quietName = (minutes: number): string => `${minutes} minutes`;

export interface CacheStudy {
  /** Cached tokens over all input tokens, for each turn, not rounded; null where the provider stated no count. */
  shares: (number | null)[];
  verdict: Verdict;
  prefixTokens: number;
  /** After one byte of the third system text changed: the shares of the next two turns. */
  changed: (number | null)[];
  /** What was still cached after so many quiet minutes. */
  quiet: Record<string, number | null>;
}

/** Invented text of about this many tokens, the same on every run but for `salt`. */
function filler(salt: string, about: number): string {
  const nouns = ['harbour', 'lantern', 'orchard', 'bridge', 'window', 'garden', 'letter', 'market'];
  const lines: string[] = [];
  for (let i = 0; lines.length * 22 < about; i++) {
    const [a, b] = [nouns[i % 8] ?? '', nouns[(i * 3 + 1) % 8] ?? ''];
    lines.push(`Rule ${i + 1} of ${salt}: when the ${a} is open, look at the ${b} first.`);
  }
  return lines.join('\n');
}

/** The parts of the prefix budget (6,600 tokens), with the three marks of the architecture's section 5. */
function layout(salt: string): { tools: ToolSchema[]; system: SystemBlock[] } {
  const tools = Array.from({ length: 10 }, (_, i): ToolSchema => ({
    ...{ name: `tool_${i}`, description: filler(`tool ${i} ${salt}`, 290) },
    parameters: { type: 'object', additionalProperties: false, properties: {} },
  }));
  const system = [
    { text: filler(`the harness ${salt}`, 650) },
    { text: filler(`the owner ${salt}`, 650), cacheMark: true as const },
    { text: filler(`the bot ${salt}`, 900), cacheMark: true as const },
    { text: filler(`the memory ${salt}`, 1_200), cacheMark: true as const },
  ];
  return { tools, system };
}

export const cacheFake = (_m: ModelInfo, waits: number): Turn[] =>
  Array.from({ length: TURNS + 2 + waits }, () => ({ events: [{ text: 'ready' }, { stop: 'end' }] }));

/** Ten turns that only grow, a changed byte, and quiet times. `salt` keeps an earlier run out of the cache. */
export async function studyCache(
  c: Try,
  o: { salt: string; quietMinutes: number[]; pause: (minutes: number) => Promise<void> },
): Promise<CacheStudy> {
  const { tools, system } = layout(o.salt);
  const messages: CanonicalMessage[] = [];
  let prefixTokens = 0;
  const turn = async (blocks: SystemBlock[]): Promise<number | null> => {
    messages.push(said(`Turn ${messages.length / 2 + 1}. Call no tool. Answer with the word ready.`));
    const events = await collect(c, { tools, system: blocks, messages, maxOutputTokens: 1_000 });
    const usage = events.find((e) => e.type === 'usage');
    const { input, cachedRead, cacheWrite, unreported } = usage?.usage ?? NO_COUNT;
    const all = input + cachedRead + cacheWrite;
    if (all === 0 || events.at(-1)?.type === 'error' || textOf(events).trim() === '')
      throw new Incomplete(`a turn of the cache study ended with ${codeOf(events)}`);
    messages.push(kept(events));
    if (prefixTokens === 0) prefixTokens = all;
    return unreported?.includes('cachedRead') === true ? null : cachedRead / all;
  };
  const shares: CacheStudy['shares'] = [];
  for (let i = 0; i < TURNS; i++) shares.push(await turn(system));
  // The state of an answer may be bound to the system text, so a changed one starts from words alone.
  for (const m of messages) m.content = m.content.filter((b) => b.type !== 'provider_state');
  const other = system.map((s, i) => (i === 2 ? { ...s, text: s.text.replace('Rule', 'rule') } : s));
  const changed = [await turn(other), await turn(other)];
  const quiet: CacheStudy['quiet'] = {};
  for (const minutes of o.quietMinutes) {
    await o.pause(minutes);
    quiet[quietName(minutes)] = await turn(other);
  }
  return { shares, verdict: verdictOf(shares), prefixTokens, changed, quiet };
}
