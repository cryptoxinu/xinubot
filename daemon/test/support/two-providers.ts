import type { TestContext } from 'node:test';
import type { ModelRef } from '../../src/models/types.ts';
import { type Lab, dayPrice, modelLab } from './model-lab.ts';
import type { ScriptError, ScriptModel, Turn } from './scripted-provider/script.ts';

export const CAPABILITIES = ['images', 'cache', 'reasoning'] as const;
export const settings = (id: string) => ({
  ...{ id, contextTokens: 200_000, maxOutputTokens: 8_000, capabilities: [...CAPABILITIES] },
});
export const says = (text: string, model?: string): Turn => ({
  ...(model === undefined ? {} : { expect: { model } }),
  events: [{ text }, { stop: 'end' }],
});
export const fails = (error: ScriptError): Turn => ({ events: [{ error }] });
export const ONE: ModelRef = { provider: 'one', model: 'strong' };
export const TWO: ModelRef = { provider: 'two', model: 'main' };

export interface Two extends Lab {
  first: string;
  second: string;
  /** Gives the limit of a sign-in its name. */
  name(profile: string, allowance: string): void;
}
/** `one` speaks Anthropic's format and has the model `strong`; `two` is a compatible endpoint with `main`. */
export async function twoProviders(
  t: TestContext,
  turns: Turn[],
  o: Parameters<typeof modelLab>[2] & { models?: Partial<ScriptModel> } = {},
): Promise<Two> {
  const of = (provider: string, model: string): ScriptModel => ({
    ...{ provider, model, contextTokens: 200_000, capabilities: [...CAPABILITIES], ...o.models },
  });
  const lab = await modelLab(
    t,
    { models: [of('one', 'strong'), of('two', 'main')], turns },
    { provider: { anthropic: 'one', openai_compatible: 'two' }, ...o },
  );
  const first = lab.profile('one', 'anthropic', { models: [settings('strong')] });
  const second = lab.profile('two', 'openai_compatible', { models: [settings('main')] });
  for (const p of ['one', 'two']) for (const space of ['personal', 'work']) lab.allow(space, p);
  lab.price('one', 'strong', dayPrice('strong'));
  lab.price('two', 'main', dayPrice('main'));
  const name = (profile: string, allowance: string): void => {
    lab.f.store?.tx((tx) =>
      tx
        .prepare("UPDATE accounts SET config = json_set(config, '$.provider.allowance', ?) WHERE id = ?")
        .run([allowance, profile]),
    );
  };
  return Object.assign(lab, { first, second, name });
}
