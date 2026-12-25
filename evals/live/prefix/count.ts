import { bytesFor, systemTokens, textTokens, toolTokens } from '../../../daemon/src/prompt/estimate.ts';
import { PREFIX_CAP, assemble } from '../../../daemon/src/prompt/assemble.ts';
import { shippedTexts } from '../../../daemon/src/prompt/built-in-sources.ts';
import type { Prefix } from '../../../daemon/src/prompt/types.ts';
import { XinuError } from '../../../daemon/src/errors.ts';
import type { ModelInfo } from '../../../daemon/src/models/types.ts';
import type { LiveLab } from '../models/lab.ts';
import { requestTools } from '../skills/tools.ts';

const SAY = 'Say yes.';
const ANSWER_TOKENS = 1_000;

const sizeOf = (p: Prefix): number => toolTokens(p.tools) + systemTokens(p.system);
function prefixWith(memory: string): Prefix {
  return assemble({
    tools: { core: requestTools(), pinned: [] },
    texts: {
      ...{ ...shippedTexts(), profile: '', standing: '', spaceIndex: '', skills: '', connectors: '' },
      memory,
    },
  }).prefix;
}
/** The tools and texts that ship, and invented memory up to the cap by our own estimate (rule 18). */
export function fullPrefix(): Prefix {
  const facts = (tokens: number): string => {
    let made = '';
    for (let i = 0; made.length < bytesFor(tokens); i++)
      made += `Fact ${i}: the lantern hangs by the gate.\n`;
    return made.slice(0, bytesFor(tokens));
  };
  const empty = sizeOf(prefixWith(facts(10)));
  // A little of it goes to what stands around the words.
  return prefixWith(facts(Math.max(10, PREFIX_CAP - empty - 20)));
}

export interface PrefixReport {
  provider: string;
  model: string;
  /** By our estimate, and as the provider counted it without the question. Null: it stated no number. */
  estimate: number;
  counted: number | null;
  costMicro: number;
  trouble?: string;
}

/** Sends the fullest prefix once, with a question of two words, and reads what the provider says that it was. */
export async function countPrefix(lab: LiveLab, model: ModelInfo): Promise<PrefixReport> {
  const prefix = fullPrefix();
  const before = lab.ledger.spentMicro;
  const r: PrefixReport = {
    ...{ provider: lab.spec.slug, model: model.model, estimate: sizeOf(prefix), counted: null, costMicro: 0 },
  };
  const request = {
    ...{ chain: [{ provider: lab.spec.slug, model: model.model, profile: lab.profile }] },
    ...{ tools: prefix.tools, system: prefix.system, maxOutputTokens: ANSWER_TOKENS },
    messages: [{ role: 'user' as const, content: [{ type: 'text' as const, text: SAY }] }],
    ...(model.efforts.includes('low') ? { effort: 'low' as const } : {}),
  };
  for await (const e of lab.stream(request)) {
    if (e.type === 'usage') {
      const { input, cachedRead, cacheWrite } = e.usage;
      const all = input + cachedRead + cacheWrite;
      if (all > 0) r.counted = all - textTokens(SAY);
    }
    if (e.type === 'error') r.trouble = e.code;
  }
  r.costMicro = lab.ledger.spentMicro - before;
  return r;
}

export const passed = (r: PrefixReport): boolean =>
  r.trouble === undefined && r.counted !== null && r.counted <= PREFIX_CAP;

export const table = (reports: readonly PrefixReport[]): string =>
  [
    '| Provider | Model | Estimate | Counted | Counted for one estimated | Dollars | |',
    '|---|---|---|---|---|---|---|',
    ...reports.map((r) => {
      const ratio = r.counted === null ? '–' : (r.counted / r.estimate).toFixed(3);
      const verdict = r.trouble ?? (r.counted === null ? 'unknown' : passed(r) ? 'pass' : 'over the cap');
      const dollars = (r.costMicro / 1_000_000).toFixed(4);
      return `| ${r.provider} | ${r.model} | ${r.estimate} | ${r.counted ?? '–'} | ${ratio} | ${dollars} | ${verdict} |`;
    }),
  ].join('\n');

/** For what starts a live suite: a model that is not there is no pass. */
export function mainOf(lab: LiveLab): ModelInfo {
  const { main } = lab.roles;
  if (main === undefined) throw new XinuError('not_found', `${lab.spec.slug} offers no model with a price`);
  return main;
}
