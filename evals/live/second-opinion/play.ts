import type { ModelInfo, ModelRequest } from '../../../daemon/src/models/types.ts';
import { textTokens } from '../../../daemon/src/prompt/estimate.ts';
import {
  ANSWER,
  COMPARE,
  FORM,
  askedAlone,
  askedToCompare,
  comparedIn,
} from '../../../daemon/src/second-opinion/prompt.ts';
import { CASES, type Case } from '../../second-opinion/cases.ts';
import { type Report, faultsOf } from '../../second-opinion/score.ts';
import type { LiveLab } from '../models/lab.ts';

const TOKENS = { answer: 3_000, compare: 1_500 } as const;
type Asked = Pick<ModelRequest, 'system' | 'messages' | 'maxOutputTokens' | 'output'>;

/** The two requests of the daemon, with its own prompts. */
const alone = (c: Case): Asked => ({
  ...{ system: [{ text: ANSWER }], maxOutputTokens: TOKENS.answer },
  messages: said(askedAlone({ question: c.question, before: '', files: 0 })),
});
const both = (c: Case): Asked => ({
  ...{ system: [{ text: COMPARE }], maxOutputTokens: TOKENS.compare, output: FORM },
  messages: said(askedToCompare(c.question, c.first, c.other)),
});
const said = (text: string): ModelRequest['messages'] => [
  { role: 'user', content: [{ type: 'text', text }] },
];

export function loadOf(cases: readonly Case[] = CASES) {
  const texts = cases.flatMap((c) => [alone(c), both(c)]).map((q) => JSON.stringify([q.system, q.messages]));
  return {
    ...{ requests: texts.length, input: texts.reduce((n, x) => n + textTokens(x), 0) },
    ...{ cachedRead: 0, cacheWrite: 0, output: cases.length * 1_200 },
  };
}

export async function play(lab: LiveLab, model: ModelInfo, cases = CASES): Promise<Report> {
  const before = lab.ledger.spentMicro;
  const chain = [{ provider: lab.spec.slug, model: model.model, profile: lab.profile }];
  const ask = async (q: Asked): Promise<string | null> => {
    if (!(await lab.rested())) return null;
    let text = '';
    for await (const e of lab.stream({ ...q, chain, tools: [] })) {
      if (e.type === 'text') text += e.text;
      else if (e.type === 'error' || (e.type === 'stop' && e.reason === 'refused')) return null;
    }
    return text.trim() === '' ? null : text;
  };
  const faults: Report['faults'] = [];
  for (const c of cases) {
    const answer = await ask(alone(c));
    const compared = comparedIn((await ask(both(c))) ?? '');
    faults.push(...faultsOf(c, answer, compared).map((fault) => ({ id: c.id, fault })));
  }
  const costMicro = lab.ledger.spentMicro - before;
  return { provider: lab.spec.slug, model: model.model, cases: cases.length, faults, costMicro };
}
