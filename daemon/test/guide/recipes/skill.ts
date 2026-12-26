import type { Recipe } from '../recipe.ts';

// It stands behind all others, as the lists are in the order of the alphabet.
const NAME = 'yearly-look';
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

export const skill: Recipe = {
  name: 'skill',
  steps: [
    {
      says: 'recipes/skills/<name>/SKILL.md',
      does: (tree) => tree.put(`recipes/skills/${NAME}/SKILL.md`, SKILL),
      ...{ check: 'builtin-text', red: /yearly-look/ },
    },
    {
      says: 'daemon/test/skills/spec-conformance.test.ts',
      does: (tree) =>
        tree.behind(
          'daemon/test/skills/spec-conformance.test.ts',
          /deepEqual\(names, \[[^;]*(?=\n {2}\]\))/,
          `\n    '${NAME}',`,
        ),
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
