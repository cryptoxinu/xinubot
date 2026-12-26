import { git } from '../git.ts';
import { MAIN } from './state.ts';
import { branchOf, nextRepair, tagOf } from './steps.ts';
import { has, inTree, lines } from './tree.ts';

/** A repair holds none of these: such a change is proved and told as a usual release. */
const NOT_IN_A_REPAIR: readonly [string, RegExp][] = [
  ['a migration', /^daemon\/src\/store\/migrations\//],
  ['what the apps and the Mac say to each other', /^proto\/(?:schema\/|breaks\.json|src\/wire\.ts)/],
  ['a right', /^daemon\/src\/access\/|\.entitlements$|\/Info\.plist$|^apps\/[^/]+\/project\.yml$/],
  ['a bot, a skill or a voice', /^recipes\//],
  ['what a release has left behind', /^releases\/\d/],
];

/** Why these commits are no repair of what is offered now, all at once. */
export function refusals(repo: string, commits: readonly string[]): string[] {
  if (commits.length === 0) return ['Name the commits of main that repair it.'];
  return commits.flatMap((name) => {
    if (!has(repo, ['rev-parse', '--verify', '--quiet', `${name}^{commit}`]))
      return [`${name} is no commit.`];
    const reasons: string[] = [];
    if (!has(repo, ['merge-base', '--is-ancestor', name, MAIN])) reasons.push(`${name} is not on main.`);
    if (has(repo, ['rev-parse', '--verify', '--quiet', `${name}^2`]))
      return [...reasons, `${name} joins branches. Name the commits themselves.`];
    const files = lines(git(repo, ['diff-tree', '--root', '--no-commit-id', '--name-only', '-r', name]));
    for (const [what, pattern] of NOT_IN_A_REPAIR)
      if (files.some((f) => pattern.test(f))) reasons.push(`${name} changes ${what}. Make a usual release.`);
    return reasons;
  });
}

/** The commits on top of the version that is offered, in the order that they have on main. Gives its number. */
export function repair(
  repo: string,
  o: { offered: string; used: readonly string[]; commits: string[] },
): string {
  const wanted = new Set(o.commits.map((c) => git(repo, ['rev-parse', `${c}^{commit}`]).trim()));
  const picked = lines(
    git(repo, ['rev-list', '--reverse', '--topo-order', `${tagOf(o.offered)}..${MAIN}`]),
  ).filter((c) => wanted.has(c));
  const missing = [...wanted].filter((c) => !picked.includes(c));
  if (missing.length > 0) throw new Error(`${o.offered} has ${missing.join(', ')} already`);
  const version = nextRepair(o.offered, o.used);
  inTree(repo, tagOf(o.offered), (root) => {
    try {
      git(root, ['cherry-pick', '-x', ...picked]);
    } catch (e) {
      throw new Error(`These commits do not fit on ${o.offered} alone. Make a usual release`, { cause: e });
    }
    git(root, ['push', '--quiet', 'origin', `HEAD:refs/heads/${branchOf({ kind: 'repair', version })}`]);
  });
  return version;
}
