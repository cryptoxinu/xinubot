import type { Wire } from './types.ts';

/**
 * Tokens of a subscription or of a sign-in, which are never sent. A compatible endpoint may use a signed token as its
 * ordinary key, so that form is refused only for the three vendors.
 */
export function isSubscriptionToken(value: string, wire: Wire): boolean {
  const key = value.trim();
  if (/^sk-ant-(?!api|admin)/i.test(key) || /^(ya29\.|sess-)/.test(key)) return true;
  return wire !== 'openai_compatible' && /^eyJ[\w-]+\./.test(key);
}
