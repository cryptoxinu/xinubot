import type { CallCosts } from '@xinu/proto';
import type { Phone, VoiceUsed } from './line.ts';
import { type Rates, minutesUsed } from './money.ts';
import type { Spent } from './settle.ts';

export interface Took {
  callId: string;
  /** What was held for it. */
  mostMicro: number;
  /** What was paid for before it was dialled. */
  lookUpMicro: number;
  seconds: number;
  /** What the service says that its line has cost. */
  costMicro?: number;
  /** So long the telephone of the owner was a second line. */
  ownerSeconds: number;
}

const unitsOf = (used: readonly VoiceUsed[]): VoiceUsed['usage']['units'] =>
  Object.assign({}, ...used.map((u) => u.usage.units)) as VoiceUsed['usage']['units'];

/** What a call has cost, once it is over, and in which parts. What nobody can count was as much as it could be. */
export async function spentOn(
  { phone, rates }: { phone: Phone; rates: Rates | null },
  o: Took,
  ask: <T>(work: () => Promise<T>) => Promise<T>,
): Promise<Spent & { costs?: CallCosts }> {
  const { seconds, ownerSeconds, lookUpMicro, mostMicro } = o;
  if (rates === null) return { micro: mostMicro, units: minutesUsed(seconds), estimated: true };
  const line = o.costMicro ?? rates.line(seconds) + rates.line(ownerSeconds);
  const minutes = [seconds, ownerSeconds].reduce((n, x) => n + (minutesUsed(x).call_minute ?? 0), 0);
  const units = {
    ...(lookUpMicro === 0 ? {} : { number_lookup: 1 }),
    ...(minutes === 0 ? {} : { call_minute: minutes }),
  };
  try {
    // Also where nobody answered: the first words were made before the number was dialled.
    const used = await ask(() => phone.voice.used(o.callId));
    const voice = rates.voiceUsed(used);
    return {
      ...{ micro: lookUpMicro + line + voice, units: { ...units, ...unitsOf(used) } },
      ...(seconds + voice === 0 ? {} : { costs: { lookUpMicro, lineMicro: line, voiceMicro: voice } }),
    };
  } catch {
    const most = seconds === 0 ? lookUpMicro + line + rates.voiceMost(60) : mostMicro;
    return { micro: Math.max(most, lookUpMicro + line), units, estimated: true };
  }
}
