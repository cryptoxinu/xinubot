import { readFileSync } from 'node:fs';
import { XinuError } from '../../../daemon/src/errors.ts';
import type { ProviderSpec } from './lab.ts';

/** The four that the contract must hold for. Models and prices come from their catalogues and the daemon's dated list. */
export const PROVIDERS: readonly ProviderSpec[] = [
  { slug: 'anthropic', wire: 'anthropic' },
  { slug: 'openai', wire: 'openai' },
  { slug: 'google', wire: 'google' },
  { slug: 'ambient', wire: 'openai_compatible', baseUrl: 'https://api.ambient.xyz/v1' },
];

/** The four, with what a settings file adds or changes. The file never holds a key. */
export function providersWith(file: string | undefined): ProviderSpec[] {
  const all = new Map(PROVIDERS.map((p) => [p.slug, p]));
  if (file === undefined) return [...all.values()];
  const { providers } = JSON.parse(readFileSync(file, 'utf8')) as { providers?: ProviderSpec[] };
  if (!Array.isArray(providers))
    throw new XinuError('invalid_argument', 'the settings file needs a list named "providers"');
  for (const p of providers) {
    if (typeof p.slug !== 'string') throw new XinuError('invalid_argument', 'each provider needs a slug');
    if (Object.keys(p).some((k) => /key|token|secret/i.test(k)))
      throw new XinuError('invalid_argument', `${p.slug}: a key does not belong in the settings file`);
    all.set(p.slug, { ...all.get(p.slug), ...p });
  }
  return [...all.values()];
}
