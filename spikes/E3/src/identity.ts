import type { Page } from 'playwright-core';

export type Identity = { is: 'match' } | { is: 'other'; expected: string; found: string } | { is: 'not_known' };
/**
 * Rule 22. Reads one element and nothing else. The answer never holds page text beyond the name found, and a page that
 * shows no name, two names or an overlong one is `not_known`.
 */
export async function identity(page: Page, place: { url: string; selector: string }, expected: string): Promise<Identity> {
  await page.goto(place.url, { waitUntil: 'domcontentloaded' });
  if (new URL(page.url()).origin !== new URL(place.url).origin) return { is: 'not_known' };
  const where = page.locator(place.selector);
  if ((await where.count()) !== 1) return { is: 'not_known' };
  const found = ((await where.textContent({ timeout: 2000 })) ?? '').trim();
  if (found === '' || found.length > 120) return { is: 'not_known' };
  return found === expected ? { is: 'match' } : { is: 'other', expected, found };
}
