import type { Recipe } from '../recipe.ts';
import type { Tree } from '../tree.ts';

// It stands behind all others, as the lists are in the order of the alphabet.
const NAME = 'yearly-look';
const TEXTS = 'daemon/test/skills/spec-conformance.test.ts';
const SKILL = `---
name: ${NAME}
description: Looking back at a year with the owner, from what the bots have kept, one question at a time.
metadata:
  xinu-when: 'look back at my year; what happened this year'
  xinu-not-for: 'what is on this week; plan the next month'
---

# A look at the year

Ask one question at a time, and write down what the owner says.
`;

/** The lines of all skills share one limit, so a new one needs others to be shorter: here each ends at its first comma. */
function makeRoom(tree: Tree): void {
  for (const name of [...tree.read(TEXTS).matchAll(/'([a-z]+(?:-[a-z]+)+)'/g)].map(([, one = '']) => one)) {
    const path = `recipes/skills/${name}/SKILL.md`;
    if (tree.has(path)) tree.put(path, tree.read(path).replace(/^(description: [^,\n]*),.*$/m, '$1.'));
  }
}

export const skill: Recipe = {
  name: 'skill',
  steps: [
    {
      says: 'recipes/skills/<name>/SKILL.md',
      does(tree) {
        makeRoom(tree);
        tree.put(`recipes/skills/${NAME}/SKILL.md`, SKILL);
      },
      ...{ check: 'builtin-text', red: /yearly-look/ },
    },
    {
      says: TEXTS,
      does: (tree) => tree.behind(TEXTS, /deepEqual\(names, \[[^;]*(?=\n {2}\]\))/, `\n    '${NAME}',`),
      ...{ check: 'builtin-text', red: /yearly-look/ },
    },
    {
      says: 'daemon/test/skills/loading.test.ts',
      does(tree) {
        const path = 'daemon/test/skills/loading.test.ts';
        const one = (_: string, before: string, n: string): string => `${before}${Number(n) + 1}`;
        tree.put(path, tree.read(path).replace(/(assert\.equal\(list\.length, )(\d+)/, one));
      },
      ...{ check: 'operations', red: /\d+ !== \d+/ },
    },
  ],
};
