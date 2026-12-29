import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { GUIDE, recipesOf } from '../../../tools/src/guide.ts';
import { ROOT } from '../../../tools/src/lib.ts';
import { type Ran, type Tree, copyTree } from './tree.ts';

export const OWN = 'its own test';

/** One step of a recipe of `docs/MAINTAIN.md`, done with an example. */
export interface Step {
  /** The path or the command as the guide says it. */
  says: string;
  does: (tree: Tree) => void | Promise<void>;
  /** What turns red without this step: `pnpm <script>`, a test by its name, or the test that comes with the example. */
  check: string;
  /** What that check then says. */
  red: RegExp;
}
export interface Recipe {
  /** The test is `guide.<name>`, and the guide names it. */
  name: string;
  /** The test that a builder writes first. */
  own?: { path: string; text: string };
  steps: readonly Step[];
}

/** So many copies of the tree are tried side by side. */
export const SIDE_BY_SIDE = { concurrency: 3 };

async function isMet(tree: Tree, { own, steps }: Recipe, check: string): Promise<Ran> {
  if (check === OWN) return tree.test([own?.path ?? assert.fail('it has no test of its own')]);
  if (check === 'pnpm typecheck')
    return tree.types(steps.map((s) => s.says).filter((path) => path.endsWith('.ts') && tree.has(path)));
  if (check.startsWith('pnpm ')) return tree.script(check.slice('pnpm '.length));
  const files = tree.filesOf(check);
  assert.notEqual(files.length, 0, `no test has the name ${check}`);
  // A test inside another one runs only with all of it.
  const isOuter = new RegExp(`^test\\(\\s*['"\`]${check}`, 'm');
  return tree.test(files, files.every((f) => isOuter.test(tree.read(f))) ? check : undefined);
}

async function followed(t: TestContext, recipe: Recipe, steps: readonly Step[]): Promise<Tree> {
  const tree = copyTree(t);
  if (recipe.own !== undefined) tree.put(recipe.own.path, recipe.own.text);
  for (const step of steps) await step.does(tree);
  return tree;
}
/** A command of a recipe. What it says is judged by the check of its step. */
export const runs = (script: string) => async (tree: Tree) => void (await tree.script(script));

/**
 * Rule 18 of L95: with every step of the recipe each check is green, and without one of them the check that the recipe
 * names is red and says why. So a recipe that has grown old cannot stay in the guide.
 */
export const follows =
  (recipe: Recipe) =>
  async (t: TestContext): Promise<void> => {
    const { name, steps, own } = recipe;
    const guide = readFileSync(join(ROOT, GUIDE), 'utf8');
    const words = (all: readonly { says: string; check: string }[] = []) =>
      all.map(({ says, check }) => ({ says, check }));
    assert.deepEqual(
      words(recipesOf(guide).find((r) => r.test === `guide.${name}`)?.steps),
      words(steps),
      `${GUIDE} and daemon/test/guide/recipes/${name}.ts say different things`,
    );

    // One tree with every step in it, which its checks only read: one after another they took as long as all the rest.
    const whole = followed(t, recipe, steps);
    whole.catch(() => undefined);
    const tries: [string, (one: TestContext) => Promise<void>][] = [
      ...[...new Set(steps.map((s) => s.check))].map((check): [string, () => Promise<void>] => [
        `all of it, ${check}`,
        async () => {
          const { isGreen, text } = await isMet(await whole, recipe, check);
          assert.ok(isGreen, `${check}:\n${text}`);
        },
      ]),
      ...steps.map((step, i): [string, (one: TestContext) => Promise<void>] => [
        `without step ${i + 1}, ${step.says}`,
        async (one) => {
          const tree = await followed(one, recipe, steps.toSpliced(i, 1));
          const { isGreen, text } = await isMet(tree, recipe, step.check);
          assert.ok(!isGreen, `${step.check} does not miss it`);
          assert.match(text, step.red, `${step.check} is red for another reason:\n${text}`);
        },
      ]),
    ];
    if (own !== undefined)
      tries.push([
        'its own test, before anything else',
        async (one) => {
          const { isGreen } = await (await followed(one, recipe, [])).test([own.path]);
          assert.ok(!isGreen, 'it needs nothing of the recipe');
        },
      ]);
    await Promise.all(tries.map(([what, does]) => t.test(what, does)));
  };
