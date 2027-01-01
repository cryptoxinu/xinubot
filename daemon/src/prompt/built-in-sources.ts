import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Labels } from '@xinu/proto';
import { withDeadline } from '../clock.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { isOn } from '../features/switches.ts';
import type { Logger } from '../log.ts';
import type { ModelRef } from '../models/types.ts';
import { itemsInForce } from '../policy/signed-items.ts';
import type { Clock } from '../ports.ts';
import type { Store } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import type { Tools } from '../tools/registry.ts';
import { textTokens } from './estimate.ts';
import { FIELDS, givenParts } from './parts.ts';
import type { BotModel, PromptSources } from './types.ts';

const NONE: Labels = { spaces: [], private: false, untrusted: false, privateSources: [] };
const UNKNOWN: Labels = { ...NONE, private: true, untrusted: true };
const read = (...path: string[]): string => readFileSync(join(import.meta.dirname, ...path), 'utf8');

/** Recall keeps to its own 150 ms. This is no wait for it, only the end of one by a module that hangs. */
const RECALL_MS = 5_000;
/** The most that the note about the tasks of a run itself may take (R-388). */
export const NOTE_TOKENS = 700;
/** The most that the rules may take which come with work that another run has given (R-376). They are never cut. */
export const GIVEN_TOKENS = 4_000;
/** The most that the owner's rules for a job may take. */
export const TASK_TOKENS = NOTE_TOKENS + GIVEN_TOKENS;
/** The reason of a run that ended because its rules could not be had. */
export const NO_RULES = 'task_rules';

export interface OwnTexts {
  harness: string;
  soul: string;
  voiceCard: string;
}
/** The texts that ship with the daemon, beside its code. */
export const shippedTexts = (): OwnTexts => ({
  harness: read('harness.md'),
  soul: read('default-bot', 'soul.md'),
  voiceCard: read('default-bot', 'voice-card.md'),
});

const ROLES = ['primary', 'writing', 'background'] as const;
type Role = (typeof ROLES)[number];

/**
 * The models that the owner's provider entries give a role, those of one space when it is named, oldest entry first. The first `primary` one talks; those of
 * other providers take over when it fails, then the `background` ones.
 */
export const modelsInForce = (store: Store, space?: string): BotModel | null =>
  store.readTx((r) => modelsSetUp(r, space) ?? firstNamed(r, space));
/**
 * Of a space whose entries give no model a role, the first that they name: which one answers is Automatic's to say
 * (R-563), and this only stands in its place where that part of the daemon is off.
 */
function firstNamed(r: Reader, space?: string): BotModel | null {
  const [first] = signedModelEntries(r, space).flatMap(({ slug, models }) =>
    models.length > 0
      ? models.map(({ model }) => ({ provider: slug, model: model ?? 'automatic' }))
      : [{ provider: slug, model: 'automatic' }],
  );
  return first === undefined ? null : { primary: first, fallback: [] };
}
/** Whether the owner has signed models for a space and given none of them a role. */
export function isLeftToAutomatic(r: Reader, space: string): boolean {
  const entries = signedModelEntries(r, space);
  return entries.length > 0 && !entries.some((e) => e.models.some((m) => ROLES.some((x) => x === m.role)));
}
interface ModelEntry {
  slug: string;
  models: { model?: string; role?: string }[];
}
/** Those of model providers, oldest first. An entry that the owner did not sign names no model (SH-14). */
const signedModelEntries = (r: Reader, space?: string): ModelEntry[] =>
  itemsInForce(r, 'provider_entry')
    .filter((e) => e.trust === 'in_force' && (space === undefined || e.key.startsWith(`${space}/`)))
    .sort((a, b) => a.since - b.since || (a.id < b.id ? -1 : 1))
    .flatMap(({ value }) => {
      const v = value as { slug?: string; kind?: string; models?: ModelEntry['models'] } | null;
      return v?.kind !== 'model' || v.slug === undefined ? [] : [{ slug: v.slug, models: v.models ?? [] }];
    });
export function modelsSetUp(r: Reader, space?: string): BotModel | null {
  const found: Record<Role, ModelRef[]> = { primary: [], writing: [], background: [] };
  for (const { slug, models } of signedModelEntries(r, space))
    for (const { model, role } of models) {
      const known = ROLES.find((x) => x === role);
      if (known === undefined || model === undefined) continue;
      const there = found[known].some((x) => x.provider === slug && x.model === model);
      if (!there) found[known].push({ provider: slug, model });
    }
  const [primary, ...others] = found.primary;
  if (primary === undefined) return null;
  const [writing] = found.writing;
  const [background] = found.background;
  const fallback = [...others.filter((x) => x.provider !== primary.provider), ...found.background];
  return {
    ...{ primary, fallback },
    ...(background === undefined ? {} : { background }),
    ...(writing === undefined ? {} : { writing }),
  };
}

interface Deps {
  clock: Clock;
  tools: Tools;
  store: () => Store;
  log: () => Logger;
  texts: OwnTexts;
  /** False: the module that gives the part is switched off, or was never started. */
  isOn: (module: string) => boolean;
}

/** One default bot and empty files, until other modules bring the parts that they own (`promptPart`). */
export function builtInSources(d: Deps): PromptSources {
  const own: PromptSources = {
    tools: (bot) => ({
      core: d.tools
        .all()
        .filter((t) => t.load === 'always' && t.isOffered?.() !== false)
        .filter(({ feature }) => feature === undefined || d.store().readTx((r) => isOn(r, feature, bot))),
      pinned: [],
    }),
    owner: () => Promise.resolve({ profile: '', standing: '', labels: NONE }),
    bot: (_, space) => {
      const model = modelsInForce(d.store(), space);
      if (model === null)
        return Promise.reject(new XinuError('provider_not_allowed', 'no model is set up to talk with'));
      return Promise.resolve({ soul: d.texts.soul, voiceCard: d.texts.voiceCard, model, labels: NONE });
    },
    memory: () => Promise.resolve({ memory: '', spaceIndex: '', labels: NONE }),
    indexes: () => Promise.resolve({ skills: '', connectors: '', labels: NONE }),
    volatile: () =>
      Promise.resolve({
        ...{ task: '', mandate: '', skills: '', recall: '', openLoops: '' },
        ...{ capture: '', house: '', meeting: '', ways: '', labels: NONE },
      }),
    opening: () => Promise.resolve({ text: '', labels: NONE, throughTseq: -1 }),
    kept: () => Promise.resolve({ text: '', labels: NONE }),
  };

  /** The given fields of a part, each function called once. A module that is off or fails leaves its fields empty. */
  const given = (part: keyof PromptSources) => {
    const owners = new Map<(...a: never[]) => unknown, { module: string; fields: string[] }>();
    for (const f of FIELDS[part]) {
      const key = `${part}.${f}` as const;
      const fn = givenParts.get(key);
      if (fn === undefined) continue;
      const module = givenParts.moduleOf(key) ?? '';
      const there = owners.get(fn);
      if (there === undefined) owners.set(fn, { module, fields: [f] });
      else there.fields.push(f);
    }
    return [...owners].map(([fn, o]) => ({ fn, ...o }));
  };
  const failed = (part: string, module: string, e: unknown): void =>
    d.log().error('prompt.part', e, { part, module });

  /** What one owner gives of a part. Of the volatile ones, none can keep a turn waiting. */
  const ask = async (part: keyof PromptSources, o: ReturnType<typeof given>[number], a: unknown[]) => {
    if (!d.isOn(o.module)) {
      // Nobody is asked in the name of a bot that nobody knows: without its models there is no turn.
      if (o.fields.includes('model'))
        throw new Error(`${o.module} is off, and with it the models of each bot`);
      return {};
    }
    const asked = Promise.resolve(o.fn(...(a as never[])) as Record<string, unknown>);
    if (part !== 'volatile') return asked;
    return withDeadline(d.clock, RECALL_MS, asked, () => new XinuError('timeout', 'it took too long'));
  };

  const merged = <K extends Exclude<keyof PromptSources, 'tools'>>(part: K): PromptSources[K] =>
    (async (...a: unknown[]) => {
      const owners = given(part);
      const covered = new Set(owners.flatMap((o) => o.fields));
      const mine = FIELDS[part].some((f) => !covered.has(f))
        ? await (own[part] as (...x: unknown[]) => Promise<object>)(...a)
        : {};
      const result: Record<string, unknown> = { ...EMPTY, ...mine };
      const labelled = FIELDS[part].some((f) => f === 'labels');
      let labels = (result['labels'] ?? NONE) as Labels;
      const answers = await Promise.allSettled(owners.map((o) => ask(part, o, a)));
      for (const [i, { module, fields }] of owners.entries()) {
        const answer = answers[i];
        const value = answer?.status === 'fulfilled' ? answer.value : {};
        if (answer?.status === 'rejected') {
          if (part === 'bot') throw answer.reason; // without its models there is no turn, and the caller tells why
          failed(part, module, answer.reason);
        }
        if (part === 'volatile' && fields.includes('task')) checkRules(value['task'], answer?.status);
        for (const f of fields) result[f] = value[f] ?? EMPTY[f];
        const says = fields.some((f) => typeof value[f] === 'string' && value[f] !== '');
        // Each speaks for its own text. One that does not say where its text comes from may have it from anywhere.
        const own = value['labels'] as Labels | undefined;
        labels = unionLabels(labels, own ?? (says ? UNKNOWN : NONE));
      }
      if (labelled) result['labels'] = labels;
      return Object.fromEntries(FIELDS[part].map((f) => [f, result[f]]));
    }) as unknown as PromptSources[K];

  return {
    tools: (bot) => {
      const result = own.tools(bot);
      for (const { fn, module, fields } of given('tools')) {
        try {
          const value = d.isOn(module)
            ? (fn(...([bot] as never[])) as Partial<ReturnType<PromptSources['tools']>>)
            : {};
          for (const f of fields as (keyof typeof result)[]) result[f] = value[f] ?? result[f];
        } catch (e) {
          failed('tools', module, e);
        }
      }
      return result;
    },
    ...{ owner: merged('owner'), bot: merged('bot'), memory: merged('memory'), indexes: merged('indexes') },
    ...{ volatile: merged('volatile'), opening: merged('opening'), kept: merged('kept') },
  };
}
/** A run without the rules that the owner set for it would break them, so it does not begin. */
function checkRules(task: unknown, status: string | undefined): void {
  const refuse = (why: string): never => {
    throw new XinuError('invalid_argument', `This could not be started: ${why}`, { reason: NO_RULES });
  };
  if (status === 'rejected') refuse('the rules for this job could not be read.');
  const tokens = typeof task === 'string' ? textTokens(task) : 0;
  if (tokens > TASK_TOKENS)
    refuse(`the rules for this job take ${tokens} tokens, and at most ${TASK_TOKENS} may be.`);
}

const EMPTY: Readonly<Record<string, unknown>> = {
  ...{ profile: '', standing: '', soul: '', voiceCard: '', memory: '', spaceIndex: '' },
  ...{
    skills: '',
    connectors: '',
    task: '',
    mandate: '',
    recall: '',
    openLoops: '',
    capture: '',
    house: '',
    meeting: '',
    ways: '',
    accounts: '',
    text: '',
    labels: NONE,
    throughTseq: -1,
  },
};
