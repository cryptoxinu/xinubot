import { randomInt } from 'node:crypto';
import { XinuError, withMore } from '../errors.ts';
import type { ErrandParts } from './parts.ts';
import { fieldsOf } from './sheet.ts';
import { matches } from './sources.ts';
import type { LineRow } from './store.ts';
import type { ErrandTabs } from './tab.ts';
import type { Errand, KeptField, PageMap } from './types.ts';
import type { Given } from './verify.ts';

/*
 * The password of a new account that the owner has signed for. It is made here and lives in this process alone, until the
 * form is over. The vault has it before the page does, so nobody ever has an account that they cannot open.
 */

const [LONGEST, SHORTEST] = [20, 8];
// Without those that a person takes for one another when they read it out of the vault.
const LETTERS = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
/** One that most sites want, and what is tried where a page takes another one or none. */
const SIGNS = ['-', '!', '@', '_', ''];

function made(length: number, sign: string): string {
  for (;;) {
    const all = Array.from({ length: length - sign.length }, () => LETTERS[randomInt(LETTERS.length)]).join(
      '',
    );
    if (![/[a-z]/, /[A-Z]/, /\d/].every((x) => x.test(all))) continue;
    const middle = Math.floor(all.length / 2);
    return all.slice(0, middle) + sign + all.slice(middle);
  }
}
type Asks = Pick<KeptField, 'maxChars' | 'pattern'>;
const fits = (word: string, fields: readonly Asks[]): boolean =>
  fields.every(
    (f) =>
      word.length <= (f.maxChars ?? word.length) &&
      (f.pattern === undefined || matches(f.pattern, word) !== false),
  );
/** One that every one of these fields takes, by their own words. Null: none that is made here does. */
export function passwordThatFits(fields: readonly Asks[]): string | null {
  const length = Math.min(LONGEST, ...fields.map((f) => f.maxChars ?? LONGEST));
  if (length < SHORTEST) return null;
  return SIGNS.map((sign) => made(length, sign)).find((word) => fits(word, fields)) ?? null;
}

/** By what the site will know the owner: their name there, or else their mail address. */
function userOf(e: Errand, lines: readonly LineRow[]): string | undefined {
  const fields = fieldsOf({ pages: [...e.plan.pages, ...e.plan.more] }).map((x) => x.field);
  const named = fields.find((f) => (f.token ?? '').toLowerCase().split(/\s+/).includes('username'));
  const field = named ?? fields.find((f) => f.kind === 'email');
  const user = lines.find((l) => l.field === field?.id)?.value;
  return user === '' ? undefined : user;
}

/**
 * What was typed into each field by this process. A password counts for the login alone that it was made for: once the
 * lines say another name, by whatever way that came into the page, the field does not hold what it should any more.
 */
export function givenBy(tabs: ErrandTabs, e: Errand, lines: readonly LineRow[]): Given {
  const there = tabs.made(e.id);
  if (there !== undefined && there.user !== userOf(e, lines)) tabs.dropMade(e.id);
  return (field) => tabs.file(e, field);
}
/** What is typed into the fields for a new password of this page. The vault has it when this returns. */
export async function passwordFor(
  p: ErrandParts,
  tabs: ErrandTabs,
  o: { e: Errand; lines: readonly LineRow[]; map: PageMap },
): Promise<string> {
  const { e, map } = o;
  const fields = map.fields.filter((f) => f.isNew === true);
  const user = userOf(e, o.lines);
  const there = tabs.made(e.id);
  if (there !== undefined && fits(there.password, fields)) return there.password;
  const password = passwordThatFits(fields);
  if (password === null)
    throw new XinuError('unsupported', 'the page takes no password that can be made here', {
      applied: false,
    });
  const logins = p.logins();
  if (logins === null)
    throw new XinuError('vault_unavailable', 'there is no vault that could keep it', { applied: false });
  try {
    await logins.keep({
      ...{ space: e.space, threadId: e.threadId, origin: map.origin, password },
      ...(user === undefined ? {} : { user }),
    });
  } catch (error) {
    throw error instanceof XinuError ? withMore(error, { applied: false }) : error;
  }
  tabs.keepMade(e.id, { password, ...(user === undefined ? {} : { user }) });
  return password;
}
