/** What the clean edition leaves out, where the rest goes, and the places that need words of their own. */

/** By the path from the root. */
export const LEFT_OUT: readonly RegExp[] = [
  /^docs\/plan\//,
  /^spikes\//,
  // This tool and its tests, and the checks of the plan's own form.
  /^tools\/(?:src|test)\/publish(?:\/|\.)/,
  /^tools\/src\/plan\.ts$/,
  /^tools\/test\/plan\/plan\.test\.ts$/,
  // It serves branches that are being built beside each other.
  /^\.github\/workflows\/lane\.yml$/,
  // It is made once and compared by its digest, so no word in it can be changed, and it stands beside its own tag.
  /^releases\/\d/,
];

/** Pages written for the clean edition, each at its path below this folder. One takes the place of a page of that path. */
export const PAGES = 'tools/src/publish/pages/';

/** Files of the plan that the code reads: a part of each stands at a place of its own. */
export interface Moved {
  from: string;
  to: string;
  /** Cuts out the part that is needed. */
  part?: (text: string) => string;
}

function piece(text: string, from: string, to: string): string {
  const [start, end] = [text.indexOf(from), text.indexOf(to)];
  if (start < 0 || end < start) throw new Error(`the part from "${from}" to "${to}" was not found`);
  return text.slice(start, end);
}

export const MOVED: readonly Moved[] = [
  {
    from: 'docs/plan/07-contracts.md',
    to: 'docs/contracts.md',
    part: (t) =>
      `# Contracts: the names that all parts share\n\nThe tables, events, routes, cards, tools, interfaces, helper operations and files of Xinu Bot. \`pnpm codegen:check\`\ncompares this file with the schema in \`proto/\`, so a change to one of them changes both.\n\n${piece(t, '\n## 1. ', '\n## 13. ').trimStart()}`,
  },
  { from: 'docs/plan/dependencies.md', to: 'docs/dependencies.md' },
  {
    from: 'docs/plan/06-verification.md',
    to: 'evals/TASKS.md',
    part: (t) =>
      `# The task suite\n\n${piece(t, '\n### 4.19', '\n### 4.20')
        .trimStart()
        .replace(/^### 4\.19 The task suite.*\n+/, '')
        .replace(/^(\| K\d\d\*? \| )(L\d+\w?)(?=, )/gm, '$1`$2`')}`,
  },
  { from: 'docs/plan/optimisation-log.md', to: 'evals/optimisation-log.md' },
];

/** The new names of these files wherever a text gives the old ones. */
export const PATHS: readonly (readonly [string, string])[] = [
  ['docs/plan/07-contracts.md', 'docs/contracts.md'],
  ['docs/plan/dependencies.md', 'docs/dependencies.md'],
  ['docs/plan/optimisation-log.md', 'evals/optimisation-log.md'],
];

/** Where a text may call the owner "he". The texts that a model reads are not among them. */
export const PEOPLE = /^(?:proto\/house\/|docs\/|evals\/TASKS\.md$)|\.(?:ts|swift|sql)$/;

/** Text that is data: a code in it means something else, or a digest covers it. */
export const VERBATIM = /^(?:pnpm-lock\.yaml|LICENSE|security\/corpus\/.*\.(?:json|txt))/;

/** Sentences that a test reads hold what looks like a code. There only comments and names of tests are cleaned. */
export const SENTENCES = /^daemon\/test\/vault\//;

/** Here a lane is the way a run goes, by the loop of the daemon or by the program of a vendor, and not a piece of a plan. */
export const LANES =
  /^daemon\/(?:(?:src|test)\/runtime\/|test\/support\/(?:plan-daemon|runtime-contract|fake-subscription-transport)\.ts$)/;
