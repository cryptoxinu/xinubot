import type { ProviderSpec } from './lab.ts';
import { PROVIDERS } from './providers.ts';

/**
 * The providers whose key the environment "live" holds; the owner need not have an account at each. Those without one
 * are named, so that nobody takes the result for one of all. Each key is read once: nothing that starts later finds it.
 */
export function withKeys(
  env: Record<string, string | undefined>,
  tell: (line: string) => void,
): { spec: ProviderSpec; key: string }[] {
  const all = PROVIDERS.map((spec) => {
    const name = `XINU_LIVE_${spec.slug.toUpperCase()}_KEY`;
    const key = env[name] ?? '';
    delete env[name];
    return { spec, key };
  });
  const there = all.filter(({ key }) => key !== '');
  if (there.length === 0) throw new Error('the environment "live" has no key of any provider');
  const without = all.filter(({ key }) => key === '').map(({ spec }) => spec.slug);
  if (without.length > 0) tell(`NOT ASKED, for there is no key: ${without.join(', ')}`);
  return there;
}
