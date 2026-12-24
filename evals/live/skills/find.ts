import { XinuError } from '../../../daemon/src/errors.ts';
import type { ModelInfo } from '../../../daemon/src/models/types.ts';
import { assemble } from '../../../daemon/src/prompt/assemble.ts';
import { shippedTexts } from '../../../daemon/src/prompt/built-in-sources.ts';
import { textTokens, toolTokens } from '../../../daemon/src/prompt/estimate.ts';
import { volatileTexts } from '../../../daemon/src/prompt/volatile.ts';
import { builtinSkills } from '../../../daemon/src/skills/disk-source.ts';
import { type Findable, findSkills } from '../../../daemon/src/skills/find.ts';
import { hintText } from '../../../daemon/src/skills/hints.ts';
import { indexText } from '../../../daemon/src/skills/index-text.ts';
import { toolCall } from '../../../daemon/src/tools/call.ts';
import held from '../../../daemon/test/fixtures/skills/held-out.json' with { type: 'json' };
import taught from '../../../daemon/test/fixtures/skills/taught.json' with { type: 'json' };
import type { LiveLab } from '../models/lab.ts';
import { requestTools } from './tools.ts';

export interface Said {
  say: string;
  /** The skill that is meant, or null when none is. */
  find: string | null;
}
export const SENTENCES: readonly Said[] = held;

export interface FindReport {
  provider: string;
  model: string;
  asked: number;
  /** Of those with a skill: the right one was loaded first. */
  right: number;
  meant: number;
  /** Another skill was loaded in its place. */
  another: number;
  /** Of those without a skill: none was loaded. */
  quiet: number;
  none: number;
  costMicro: number;
  trouble?: string;
}
/** What the release holds a model to. Without an answer to every sentence nothing was learned. */
export const passed = (r: FindReport): boolean =>
  r.trouble === undefined &&
  r.asked === r.meant + r.none &&
  r.right / r.meant >= 0.9 &&
  r.quiet / r.none >= 0.9;

const TAUGHT: readonly Findable[] = taught.map(({ name, title, description, when, body }) => ({
  ...{ name, about: { title, description, when: [when], notFor: [], body } },
}));

/** What a bot with these skills gets: the prompt that ships, its index, and what stands beside each message. */
export async function setting(ownSkills: readonly Findable[] = TAUGHT) {
  const skills: Findable[] = [...ownSkills, ...(await builtinSkills().list()).filter((s) => s.off !== true)];
  const own = new Set(ownSkills.map((s) => s.name));
  const index = indexText(
    skills.map((s) => ({
      ...{ name: s.name, line: s.about.description, uses: 0, builtin: !own.has(s.name) },
    })),
  );
  const { prefix } = assemble({
    tools: { core: requestTools(), pinned: [] },
    texts: {
      ...{ ...shippedTexts(), profile: '', standing: '', memory: '', spaceIndex: '', connectors: '' },
      skills: index,
    },
  });
  const beside = (say: string): string =>
    volatileTexts({
      ...{ now: 'It is Tuesday, 5 May 2026, 10:00.', task: '', recall: '', openLoops: '' },
      skills: hintText(findSkills(say, skills), { changed: [], gone: [] }),
    })
      .map((v) => v.text)
      .join('\n');
  return { prefix, beside };
}

/** The tokens that the whole set sends once, by our own estimate. */
export async function tokensOf(sentences: readonly Said[] = SENTENCES): Promise<number> {
  const { prefix, beside } = await setting();
  const fixed = toolTokens(prefix.tools) + prefix.system.reduce((n, s) => n + textTokens(s.text), 0);
  return sentences.reduce((n, s) => n + fixed + textTokens(beside(s.say)) + textTokens(s.say), 0);
}

/** The skill that this call loads, or null. */
function loadedBy(name: string, args: unknown): string | null {
  const a = args as { name?: unknown; operation?: unknown; args?: { name?: unknown } } | null;
  if (name !== toolCall.name || a?.name !== 'skill' || a.operation !== 'load') return null;
  return typeof a.args?.name === 'string' ? a.args.name.replace(/^.*:/, '') : null;
}

/** Asks one model each sentence once, in a conversation of its own, and counts what it loads first. */
export async function askAll(
  lab: LiveLab,
  model: ModelInfo,
  sentences: readonly Said[] = SENTENCES,
  ownSkills: readonly Findable[] = TAUGHT,
): Promise<FindReport> {
  const { prefix, beside } = await setting(ownSkills);
  const r: FindReport = {
    ...{ provider: lab.spec.slug, model: model.model, asked: 0, right: 0, another: 0, quiet: 0 },
    ...{ meant: sentences.filter((s) => s.find !== null).length, none: 0, costMicro: 0 },
  };
  r.none = sentences.length - r.meant;
  const before = lab.ledger.spentMicro;
  for (const { say, find } of sentences) {
    let first: string | null = null;
    let ended = false;
    const request = {
      ...{ chain: [{ provider: lab.spec.slug, model: model.model, profile: lab.profile }] },
      ...{ tools: prefix.tools, system: prefix.system, maxOutputTokens: 1_000 },
      messages: [
        {
          role: 'user' as const,
          content: [beside(say), say].map((text) => ({ type: 'text' as const, text })),
        },
      ],
      ...(model.efforts.includes('low') ? { effort: 'low' as const } : {}),
    };
    if (!(await lab.rested()))
      throw new XinuError('provider_capacity', 'the provider asked for a long pause');
    for await (const e of lab.stream(request)) {
      if (e.type === 'tool_call') first ??= loadedBy(e.name, e.args);
      if (e.type === 'stop') ended = true;
      if (e.type === 'error') r.trouble = e.code;
    }
    r.costMicro = lab.ledger.spentMicro - before;
    if (!ended) {
      r.trouble ??= 'no answer';
      break;
    }
    r.asked += 1;
    if (find === null) r.quiet += Number(first === null);
    else if (first === find) r.right += 1;
    else if (first !== null) r.another += 1;
  }
  return r;
}

export const table = (reports: readonly FindReport[], pass = passed): string =>
  [
    '| Provider | Model | Right skill | Another one | None where none is meant | Dollars | |',
    '|---|---|---|---|---|---|---|',
    ...reports.map((r) =>
      [
        ...['', r.provider, r.model, `${r.right} of ${r.meant}`, r.another, `${r.quiet} of ${r.none}`],
        ...[(r.costMicro / 1_000_000).toFixed(3), r.trouble ?? (pass(r) ? 'pass' : 'fail'), ''],
      ].join(' | '),
    ),
  ]
    .map((line) => line.trim())
    .join('\n');
