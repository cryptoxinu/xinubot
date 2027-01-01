import type { NamedAccount } from '../../browser/new-site.ts';
import { labelsIn } from '../../browser/which-account.ts';
import type { RuleCheck, TaskJson, TaskSource } from '../schema/types.ts';

/** The accounts of the owner at a site that the bot of a task may use, by the names that they have in Connections. */
export type AccountsAt = (origin: string) => readonly (NamedAccount & { isMine?: boolean })[];

/** The words speak of who is signed in. "Work" alone is no account: "for my work trips" names none. */
const SIGNS_IN =
  /(?<!\p{L})(?:accounts?|log ?ins?|logged ?in|logging ?in|sign(?:ed|ing)?[ -]?in|profile|konto|cuenta|compte)(?!\p{L})/iu;
/** They may say which one is not meant. Then nothing is bound by code, and the lookup asks. */
const SAYS_NO =
  /(?<!\p{L})(?:not|never|no|nor|without|except|instead of|rather than|\p{L}+n['’]t|nicht|nie|kein\p{L}*|ohne|sin|sans)(?!\p{L})/iu;
const letters = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** The one account that these words name for a place. Null: none, or more than one. */
export function accountIn(words: string, s: Pick<TaskSource, 'origin'>, at: AccountsAt): NamedAccount | null {
  const { origin } = s;
  if (origin === undefined || !SIGNS_IN.test(words) || SAYS_NO.test(words)) return null;
  const host = letters(new URL(origin).host);
  // Whoever says the name of the site has named none of its accounts.
  const named = labelsIn(
    words,
    at(origin).filter(({ label }) => !host.includes(letters(label))),
  );
  const [only, ...others] = named;
  return only === undefined || others.length > 0 ? null : only;
}

const namesOf = (s: TaskSource): string[] => [
  ...[s.label, ...(s.label.match(/\p{Lu}[\p{L}\p{N}&]*/gu) ?? [])].map(letters),
  ...(s.origin === undefined ? [] : [letters(new URL(s.origin).host)]),
];
/** The places that a rule speaks of: those that it names, else the only one of the task. */
function placesOfRule(words: string, sources: readonly TaskSource[]): TaskSource[] {
  const said = letters(words);
  const sites = sources.filter((s) => s.origin !== undefined);
  const named = sites.filter((s) => namesOf(s).some((n) => n.length > 2 && said.includes(n)));
  return named.length > 0 ? named : new Set(sites.map((s) => s.origin)).size === 1 ? sites : [];
}
/** "At Larkwing always use my Work login": the account by its id, found by code in the owner's own words. */
export function accountRule(
  words: string,
  sources: readonly TaskSource[],
  at: AccountsAt,
): RuleCheck | undefined {
  const found = new Map(
    placesOfRule(words, sources).flatMap((s): [string, RuleCheck][] => {
      const account = accountIn(words, s, at)?.account;
      return s.origin === undefined || account === undefined
        ? []
        : [[`${s.origin} ${account}`, { kind: 'account_at', origin: s.origin, account }]];
    }),
  );
  return found.size === 1 ? [...found.values()][0] : undefined;
}

/**
 * Each place with the account that the owner named for it: in their words for the place, in its steps, and in a rule of
 * its own, of which the newest counts. `was`: words that stood there before have been read then, and an account that got
 * their name since is none that they meant.
 */
export function withAccounts(task: TaskJson, at: AccountsAt | undefined, was?: TaskJson): TaskJson {
  if (at === undefined) return task;
  const old = new Set(
    was === undefined
      ? []
      : [
          ...was.sources.map((s) => s.label),
          ...was.steps.map((s) => s.text),
          ...was.rules.map((r) => r.words),
        ],
  );
  const sources = task.sources.map((s): TaskSource => {
    const rules = task.rules.filter((r) => r.check?.kind === 'account_at' && r.check.origin === s.origin);
    const words = [
      ...[s.label, ...task.steps.filter((x) => x.source === s.id).map((x) => x.text)],
      ...rules.map((r) => r.words),
    ].filter((w) => !old.has(w));
    const account = words.reduce<string | undefined>(
      (now, w) => accountIn(w, s, at)?.account ?? now,
      s.account,
    );
    return account === undefined || account === s.account ? s : { ...s, account };
  });
  return { ...task, sources };
}
