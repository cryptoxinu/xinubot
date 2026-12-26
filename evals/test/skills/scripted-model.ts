import type { TestContext } from 'node:test';
import { FakeClock } from '../../../daemon/test/support/fake-clock.ts';
import { ScriptedProvider, type Turn } from '../../../daemon/test/support/scripted-provider/script.ts';
import { wireServer } from '../../../daemon/test/support/scripted-provider/wire-server.ts';
import { fake } from '../../../daemon/test/support/temp-store.ts';
import { liveLab } from '../../live/models/lab.ts';
import { Ledger } from '../../live/models/ledger.ts';
import { type Said, askAll } from '../../live/skills/find.ts';

export const load = (name: string): Turn => ({
  events: [
    { tool_call: { name: 'tool_call', args: { name: 'skill', operation: 'load', args: { name } } } },
    { stop: 'tool_calls' },
  ],
});
export const talk: Turn = { events: [{ text: 'Sure.' }, { stop: 'end' }] };
export const perfect = ({ find }: Said): Turn => (find === null ? talk : load(find));

/** A scripted model behind the lab in which the live workflow asks a real one. */
export async function scriptedLab(
  t: TestContext,
  script: Pick<ConstructorParameters<typeof ScriptedProvider>[0], 'turns' | 'answer'>,
  o: { cap?: number; sees?: true } = {},
) {
  const clock = new FakeClock();
  const limits = { contextTokens: 200_000, maxOutputTokens: 8_000 };
  const capabilities: 'images'[] = o.sees === true ? ['images'] : [];
  const model = { provider: 'fake', model: 'main', ...limits, capabilities, bindsHistory: false };
  const plays = new ScriptedProvider({ models: [model], ...script }, clock);
  const server = await wireServer(t, { script: plays, clock, provider: { anthropic: 'fake' } });
  const ledger = new Ledger({ capMicro: (o.cap ?? 5) * 1_000_000, warnMicro: 5_000_000, warn: () => {} });
  const spec = {
    ...{ slug: 'fake', wire: 'anthropic' as const, baseUrl: server.baseUrl('anthropic') },
    ...{ prices: { main: [2, 10] as [number, number] }, roles: { main: 'main' } },
    models: [{ id: 'main', ...limits, capabilities, efforts: [] }],
  };
  const lab = await liveLab(t, { spec, key: fake('key-', 40, 1), ledger });
  const { main } = lab.roles;
  if (main === undefined) throw new Error('no main model');
  return { lab, main, calls: () => server.calls() };
}

/** Asks a scripted model these sentences in the way in which the live workflow asks a real one. */
export async function askScripted(
  t: TestContext,
  sentences: readonly Said[],
  answer: (s: Said, i: number) => Turn,
  o: { cap?: number; skills?: Parameters<typeof askAll>[3] } = {},
) {
  const { lab, main, calls } = await scriptedLab(t, { turns: sentences.map(answer) }, o);
  return { report: await askAll(lab, main, sentences, o.skills), calls: calls() };
}
