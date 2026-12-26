import type { Recipe } from '../recipe.ts';

const NAME = 'yard-work';
const OURS = `recipes/bots/${NAME}.xinu-recipe.json`;
const [TEST, COMES_IN] = ['daemon/test/bots/starters.test.ts', 'daemon/test/bots/recipes.test.ts'];

export const starter: Recipe = {
  name: 'starter',
  steps: [
    {
      says: 'recipes/bots/<name>.xinu-recipe.json',
      does(tree) {
        const like = tree.read('recipes/bots/research.xinu-recipe.json');
        tree.put(OURS, like.replace('"name": "Research"', '"name": "Yard work"'));
      },
      ...{ check: 'recipe.starters', red: /yard-work/ },
    },
    {
      says: 'recipes/bots/<name>.xinu-recipe.json',
      does(tree) {
        if (!tree.has(OURS)) return;
        const look = '"look": { "shape": "tent", "colour": "lime" }';
        tree.put(OURS, tree.read(OURS).replace(/"look": \{[^}]*\}/, look));
      },
      ...{ check: 'bot.look', red: /each starter has a look of its own/ },
    },
    {
      says: TEST,
      does(tree) {
        tree.behind(TEST, /deepEqual\(starters\(\), \[[^;]*(?=\n {2}\]\))/, `\n    '${NAME}',`);
        tree.behind(
          TEST,
          /starter\(slug\)\.tools\]\)\), \{[^;]*(?=\n {2}\}\))/,
          `\n    '${NAME}': ['browser', 'files_write', 'schedule'],`,
        );
      },
      ...{ check: 'recipe.starters', red: /yard-work/ },
    },
    {
      says: COMES_IN,
      does(tree) {
        const one = (_: string, before: string, n: string): string => `${before}${Number(n) + 1}`;
        const [head = '', ...rest] = tree.read(COMES_IN).split(/(?=^test\('recipe\.starters)/m);
        tree.put(COMES_IN, head + rest.join('').replace(/(assert\.equal\(b\.commits\(\), )(\d+)/, one));
      },
      ...{ check: 'recipe.starters', red: /\d+ !== \d+/ },
    },
  ],
};
