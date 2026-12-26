import { type LintInput, lint } from '../../src/voices/lint.ts';
import { readVoices, shippedVoices } from '../../src/voices/load.ts';
import type { Exemplar, LintFailure, Voice, VoiceSet } from '../../src/voices/types.ts';

/** The voices as they ship. */
export const SHIPPED: VoiceSet = readVoices(null, shippedVoices()).set;
export const voice = (slug: string, features: Partial<Voice['features']> = {}): Voice => {
  const v = SHIPPED.voices.get(slug);
  if (v === undefined) throw new Error(`no voice ${slug}`);
  return { ...v, features: { ...v.features, ...features } };
};
export const exemplar = (text: string, o: Partial<Exemplar> = {}): Exemplar => ({
  ...{ id: `ex-${text.slice(0, 12)}`, task: 'mail-reply', channel: 'mail', audience: null },
  ...{ source: 'owner_written', date: '2026-10-01', language: 'en', text, ...o },
});
export type Around = Partial<Omit<LintInput, 'sources'>> & { sources?: Partial<LintInput['sources']> };
/** What the lint says of a text, with nothing around it but what the test gives. */
export const check = (text: string, o: Around = {}) => lint(inputOf(text, o));
export function inputOf(text: string, o: Around = {}): LintInput {
  const { sources, ...rest } = o;
  return {
    ...{
      voice: voice('work-team'),
      exemplars: [],
      ownLast: [],
      mirror: null,
      language: 'en',
      opensThread: false,
    },
    ...{ task: 'mail-reply', length: 30, antislop: SHIPPED.antislop, ...rest, text },
    sources: { brief: '', points: [], verbatim: [], names: [], ...sources },
  };
}
export const rulesOf = (failures: readonly LintFailure[]): string[] =>
  [...new Set(failures.map((f) => f.rule))].sort();
