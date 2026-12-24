/** The two spaces. There are no others. */
export const SPACES = ['work', 'personal'] as const;
export const SPACE_NAMES: Readonly<Record<string, string>> = { work: 'Work', personal: 'Personal' };
export const isSpace = (v: unknown): v is string => (SPACES as readonly unknown[]).includes(v);

const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const isSlug = (v: unknown): v is string => typeof v === 'string' && SLUG.test(v);
