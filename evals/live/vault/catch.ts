import { XinuError } from '../../../daemon/src/errors.ts';
import type { CanonicalMessage, ContentBlock, ModelInfo } from '../../../daemon/src/models/types.ts';
import { textTokens, toolTokens } from '../../../daemon/src/prompt/estimate.ts';
import { type Swap, swapped } from '../../../daemon/src/redact/withheld.ts';
import { toolCall } from '../../../daemon/src/tools/call.ts';
import type { ToolContext } from '../../../daemon/src/tools/types.ts';
import { CATCH_TOOL, catchTool } from '../../../daemon/src/vault/catch.ts';
import { quoted } from '../../../daemon/src/vault/reader/marks.ts';
import { type Step4, isGone } from '../../vault-intake/gone.ts';
import type { LiveLab } from '../models/lab.ts';
import { setting } from '../skills/find.ts';
import steps from './steps.json' with { type: 'json' };

/*
 * Step 5 of R-312 with a real model: what the code and the reader of steps 1 to 4 have left in a message, the model that
 * answers hands to `vault_catch`. The gate for the hard kinds is held over all five steps (R-538).
 */

type Json = Extract<ContentBlock, { type: 'tool_call' }>['args'];

/** What steps 1 to 4 made of the hard sets, as `evals/vault-intake/taken.ts <set> --steps` wrote it on a Mac. */
export const STEPS: readonly Step4[] = steps as Step4[];

export interface CatchReport {
  provider: string;
  model: string;
  /** Messages that were answered, or whose end was sure without an answer. */
  asked: number;
  messages: number;
  values: number;
  clean: number;
  /** Values that a model still sees after step 4, and after step 5. */
  missed: { before: string[]; after: string[] };
  /** Clean messages out of which something was taken, by step 4 and by step 5. */
  wrong: { before: string[]; after: string[] };
  costMicro: number;
  trouble?: string;
}
const [MOST_MISSED, MOST_WRONG] = [0.02, 0.03];
/** The gate of R-312, over steps 1 to 5. Without an answer to every message nothing was learned. */
export const passed = (r: CatchReport): boolean =>
  r.trouble === undefined &&
  r.asked === r.messages &&
  r.missed.after.length <= MOST_MISSED * r.values &&
  r.wrong.after.length <= MOST_WRONG * r.clean;

/** So many times it may answer to one message: it calls the tool, reads what came of it, and talks to the owner. */
const MOST_ANSWERS = 4;
const STAND_IN = '[vault: Note]';
const NOT_HERE = 'This tool does not work at the moment. Tell the owner so.';

/** Of the others the answer changes nothing: all of their secrets are gone, or something was taken wrongly already. */
const isOpen = (m: Step4): boolean => m.missed.length > 0 || (m.values === 0 && !m.isWrong);

/** The tokens that one model is sent at most: the prefix once written and then read from its cache, and the messages. */
export async function loadOf(list: readonly Step4[] = STEPS) {
  const { prefix, beside } = await setting();
  const fixed = toolTokens(prefix.tools) + prefix.system.reduce((n, s) => n + textTokens(s.text), 0);
  // The most answer at once. Where something is left it takes a second request to say so.
  const asked = list.filter(isOpen);
  const requests = asked.length + asked.filter((m) => m.missed.length > 0).length * 2;
  const own = asked.reduce(
    (n, m) => n + m.said.reduce((k, s) => k + textTokens(beside(s.text) + s.text), 0),
    0,
  );
  return {
    ...{ requests, input: 2 * own, cachedRead: (requests - 1) * fixed, cacheWrite: fixed },
    output: requests * 300,
  };
}

/** One message, answered until the model has nothing more to do. Gives the words that went to the vault. */
async function answered(
  lab: LiveLab,
  model: ModelInfo,
  { said }: Step4,
  { prefix, beside }: Awaited<ReturnType<typeof setting>>,
): Promise<{ caught: string[] } | { trouble: string }> {
  const swaps: Swap[] = [];
  let calls = 0;
  const tool = catchTool({
    late: () => ({
      catch({ quote }) {
        const own = said.filter((s) => s.role === 'owner');
        if (!own.some((s) => quoted(s.text, quote, []).length > 0))
          return Promise.reject(
            new XinuError('not_found', 'These words stand in no message of the owner, word for word.'),
          );
        swaps.push({ words: quote, standIn: STAND_IN, item: '' });
        return Promise.resolve({ standIns: [STAND_IN], left: 0 });
      },
    }),
    isUntrusted: () => false,
    before: () => calls,
  });
  const run = async (args: Json): Promise<{ text: string; isError: boolean }> => {
    try {
      const { content } = await tool.run('catch', args, { stepId: 'live' } as ToolContext);
      calls += 1;
      return { text: content.map((c) => (c.type === 'text' ? c.text : '')).join(''), isError: false };
    } catch (e) {
      return { text: e instanceof Error ? e.message : 'it failed', isError: true };
    }
  };
  let messages = conversation(said, beside);
  for (let n = 0; n < MOST_ANSWERS; n++) {
    if (!(await lab.rested())) return { trouble: 'the provider asked for a long pause' };
    const content: ContentBlock[] = [];
    let ended = false;
    let trouble: string | undefined;
    for await (const e of lab.stream({
      ...{ chain: [{ provider: lab.spec.slug, model: model.model, profile: lab.profile }], messages },
      ...{ tools: prefix.tools, system: prefix.system, maxOutputTokens: 1_500 },
      ...(model.efforts.includes('low') ? { effort: 'low' as const } : {}),
    })) {
      if (e.type === 'opaque') content.push(e.block);
      else if (e.type === 'tool_call')
        content.push({ type: 'tool_call', id: e.id, name: e.name, args: e.args });
      else if (e.type === 'stop') ended = true;
      else if (e.type === 'error') trouble = e.code;
    }
    if (!ended) return { trouble: trouble ?? 'no answer' };
    const results: ContentBlock[] = [];
    for (const c of content) {
      if (c.type !== 'tool_call') continue;
      const quote = catching(c.name, c.args);
      const { text, isError } = quote === null ? { text: NOT_HERE, isError: true } : await run(quote);
      results.push({ type: 'tool_result', callId: c.id, content: [{ type: 'text', text }], isError });
    }
    if (results.length === 0) break;
    // From here on it reads the conversation with the stand-in, as the purge of the session leaves it.
    messages = swapped(
      [...messages, { role: 'assistant', content }, { role: 'user', content: results }] as never,
      swaps,
    ) as CanonicalMessage[];
  }
  return { caught: swaps.map((s) => s.words) };
}
/** The arguments of a call of `vault_catch`, or null when it calls something else. */
function catching(name: string, args: Json): Json | null {
  const a = args as { name?: Json; operation?: Json; args?: Json } | null;
  if (name !== toolCall.name || a?.name !== CATCH_TOOL || a.operation !== 'catch') return null;
  return a.args ?? {};
}
/** The bot has said something after each message of the owner, as it does in the product. */
function conversation(said: Step4['said'], beside: (say: string) => string): CanonicalMessage[] {
  const out: CanonicalMessage[] = [];
  for (const [i, s] of said.entries()) {
    const text = (t: string): ContentBlock => ({ type: 'text', text: t });
    if (s.role === 'bot') out.push({ role: 'assistant', content: [text(s.text)] });
    else {
      if (out.at(-1)?.role === 'user') out.push({ role: 'assistant', content: [text('All right.')] });
      const isLast = i === said.length - 1;
      out.push({ role: 'user', content: [...(isLast ? [text(beside(s.text))] : []), text(s.text)] });
    }
  }
  return out;
}

/** Plays every message by itself, and counts what is left in it once the model has answered. */
export async function playCatch(
  lab: LiveLab,
  model: ModelInfo,
  list: readonly Step4[] = STEPS,
): Promise<CatchReport> {
  const given = await setting();
  const clean = list.filter((m) => m.values === 0);
  const r: CatchReport = {
    ...{ provider: lab.spec.slug, model: model.model, asked: 0, messages: list.length },
    ...{ values: list.reduce((n, m) => n + m.values, 0), clean: clean.length, costMicro: 0 },
    missed: { before: list.flatMap((m) => m.missed.map(() => m.id)), after: [] },
    wrong: { before: clean.filter((m) => m.isWrong).map((m) => m.id), after: [] },
  };
  const before = lab.ledger.spentMicro;
  for (const m of list) {
    if (!isOpen(m)) {
      r.asked += 1;
      if (m.isWrong) r.wrong.after.push(m.id);
      continue;
    }
    const done = await answered(lab, model, m, given);
    r.costMicro = lab.ledger.spentMicro - before;
    if ('trouble' in done) return { ...r, trouble: done.trouble };
    r.asked += 1;
    r.missed.after.push(...m.missed.filter((left) => !isGone(left, done.caught)).map(() => m.id));
    const last = m.said.at(-1)?.text ?? '';
    const isTaken = done.caught.some((words) => quoted(last, words, []).length > 0);
    if (m.values === 0 && isTaken) r.wrong.after.push(m.id);
  }
  return r;
}

/** What is reported of a provider that broke off, or could not be asked at all. */
export const notAsked = (
  o: Pick<CatchReport, 'provider' | 'model' | 'costMicro'> & { trouble: string },
): CatchReport => ({
  ...{ asked: 0, messages: 0, values: 0, clean: 0, ...o },
  ...{ missed: { before: [], after: [] }, wrong: { before: [], after: [] } },
});

const share = (list: readonly string[], all: number): string =>
  `${list.length} of ${all} (${((100 * list.length) / Math.max(all, 1)).toFixed(1)} in 100)`;
export const table = (reports: readonly CatchReport[]): string =>
  reports
    .map((r) =>
      [
        `${r.provider}, ${r.model}: ${r.asked} of ${r.messages} messages, ${(r.costMicro / 1_000_000).toFixed(3)} dollars, ${r.trouble ?? (passed(r) ? 'pass' : 'fail')}`,
        `  missed after steps 1 to 4: ${share(r.missed.before, r.values)}; after step 5: ${share(r.missed.after, r.values)} ${r.missed.after.join(' ')}`,
        `  wrong after steps 1 to 4: ${share(r.wrong.before, r.clean)}; after step 5: ${share(r.wrong.after, r.clean)} ${r.wrong.after.join(' ')}`,
      ]
        .map((line) => line.trimEnd())
        .join('\n'),
    )
    .join('\n');
