import type {
  CanonicalMessage,
  ModelInfo,
  SystemBlock,
  ToolSchema,
} from '../../../daemon/src/models/types.ts';
import type { Turn } from '../../../daemon/test/support/scripted-provider/script.ts';
import { type Try, codeOf, collect, kept, said } from './cases.ts';

/** `07-contracts.md`, section 11, "Cache-share gate". */
export const SHARE_GATE = 0.7;
const TURNS = 10;

export interface CacheStudy {
  /** Cached tokens over all input tokens, for each turn. */
  shares: number[];
  /** `unknown`: this kind of endpoint need not state cached tokens, and it stated none. */
  verdict: 'pass' | 'fail' | 'unknown';
  prefixTokens: number;
  /** After one byte of the third system text changed: the shares of the next two turns. */
  changed: number[];
  /** What was still cached after so many quiet minutes. */
  quiet: Record<string, number>;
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
  const turn = async (blocks: SystemBlock[]): Promise<number> => {
    messages.push(said(`Turn ${messages.length / 2 + 1}. Call no tool. Answer with the word ready.`));
    const events = await collect(c, { tools, system: blocks, messages, maxOutputTokens: 1_000 });
    const usage = events.find((e) => e.type === 'usage');
    if (usage === undefined || usage.estimated || events.at(-1)?.type === 'error')
      throw new Error(`a turn of the cache study ended with ${codeOf(events)}`);
    messages.push(kept(events));
    const { input, cachedRead, cacheWrite } = usage.usage;
    const all = input + cachedRead + cacheWrite;
    if (prefixTokens === 0) prefixTokens = all;
    return Number((cachedRead / all).toFixed(3));
  };
  const shares: number[] = [];
  for (let i = 0; i < TURNS; i++) shares.push(await turn(system));
  // The state of an answer may be bound to the system text, so a changed one starts from words alone.
  for (const m of messages) m.content = m.content.filter((b) => b.type !== 'provider_state');
  const other = system.map((s, i) => (i === 2 ? { ...s, text: s.text.replace('Rule', 'rule') } : s));
  const changed = [await turn(other), await turn(other)];
  const quiet: Record<string, number> = {};
  for (const minutes of o.quietMinutes) {
    await o.pause(minutes);
    quiet[`${minutes} minutes`] = await turn(other);
  }
  const silent = shares.every((s) => s === 0) && c.lab.spec.wire === 'openai_compatible';
  const verdict = silent ? 'unknown' : shares.slice(2).every((s) => s >= SHARE_GATE) ? 'pass' : 'fail';
  return { shares, verdict, prefixTokens, changed, quiet };
}
