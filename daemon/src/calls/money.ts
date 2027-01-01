import { type NewUsage, type Budget } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import type { Prices, UnitName } from '../models/types.ts';
import type { LineService, PhoneVoice, VoiceUsed } from './line.ts';

/** What the parts of a call cost by the prices in force. Each of these throws `price_unknown` when one has none. */
export interface Rates {
  provider: string;
  model: string;
  version: number;
  lookUp: number;
  /** The line for so long. A minute that has begun is a whole one. */
  line(seconds: number): number;
  voiceMost(seconds: number): number;
  voiceUsed(used: readonly VoiceUsed[]): number;
  /**
   * All that is paid from the signature on: the look-up right before dialling, the line and the voice at their dearest, and
   * the telephone of the owner as a second line, as they may take the call over at any moment.
   */
  most(seconds: number): number;
}

const minutesOf = (seconds: number): number => Math.ceil(seconds / 60);

export function ratesOf(
  prices: Prices,
  service: LineService,
  voice: { provider: string },
  most: PhoneVoice['most'],
): Rates {
  const line = { provider: service.provider, model: service.model };
  const talk = (model: string): { provider: string; model: string } => ({ provider: voice.provider, model });
  const unit = (name: UnitName) =>
    prices.worstCase(line, { requestBytes: 0, ratio: null, maxOutputTokens: 0, units: { [name]: 1 } });
  const [lookUp, minute] = [unit('number_lookup'), unit('call_minute')];
  const voiceMost = (seconds: number): number => {
    const all = most(seconds);
    const uses = ({ use: u }: (typeof all)[number]): boolean =>
      [u.requestBytes, u.maxOutputTokens, u.images ?? 0, ...Object.values(u.units ?? {})].some((n) => n > 0);
    // A voice that names nothing that it uses would look free.
    if (all.length === 0 || !all.every(uses))
      throw new XinuError('price_unknown', 'the voice does not say what it uses at most');
    return all.reduce((sum, { model, use }) => sum + prices.worstCase(talk(model), use).micro, 0);
  };
  const lineFor = (seconds: number): number => minute.micro * minutesOf(seconds);
  return {
    ...{ ...line, version: minute.priceVersion, lookUp: lookUp.micro, line: lineFor, voiceMost },
    voiceUsed: (used) =>
      used.reduce((sum, { model, usage }) => sum + prices.exact(talk(model), usage).micro, 0),
    most: (seconds) => lookUp.micro + 2 * lineFor(seconds) + voiceMost(seconds),
  };
}

/** What was used of the line and the voice, as one row of the usage: it was held as one sum too. */
export function usageOf(
  r: Pick<Rates, 'provider' | 'model'>,
  costMicro: number,
  units: Partial<Record<UnitName, number>>,
  estimated = false,
): NewUsage {
  return {
    ...{ provider: r.provider, model: r.model, input: 0, cachedRead: 0, cacheWrite: 0, output: 0 },
    ...{ units, requestBytes: 0, costMicro, estimated },
  };
}
export const minutesUsed = (seconds: number): Partial<Record<UnitName, number>> =>
  seconds > 0 ? { call_minute: minutesOf(seconds) } : {};

type Beside = ReturnType<Budget['beside']>;
/** Holds this much, or throws. `what` names the step of the call that it is for. */
export function hold(
  b: Beside,
  o: {
    runId: string;
    stepId: string;
    amountMicro: number;
    rates: Pick<Rates, 'provider' | 'model' | 'version'>;
  },
): string {
  const { provider, model, version } = o.rates;
  const held = b.reserve({
    ...{ runId: o.runId, stepId: o.stepId, attempt: 1, amountMicro: o.amountMicro },
    ...{ priceVersion: version, provider, model },
  });
  if (held.ok) return held.id;
  throw new XinuError('out_of_budget', 'this call would go over what may be spent', { limit: held.limit });
}

/** One paid step that is no part of the signed sum. Once it has begun it counts in full, whatever came of it. */
export async function paid<T>(
  b: Beside,
  o: { runId: string; stepId: string; unit: UnitName; micro: number; rates: Rates },
  work: () => Promise<T>,
): Promise<T> {
  const id = hold(b, { runId: o.runId, stepId: o.stepId, amountMicro: o.micro, rates: o.rates });
  try {
    return await work();
  } finally {
    b.settle(id, usageOf(o.rates, o.micro, { [o.unit]: 1 }));
  }
}
