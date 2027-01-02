import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { GUIDE, checkGuide, recipesOf } from '../../src/guide.ts';
import { ROOT } from '../../src/lib.ts';
import { scratchDir } from '../helpers.ts';

/** Put together here, so that this file has no test of that name itself. */
const tested = (name: string): string => `${'te'}${'st'}('${name}: it works', () => undefined);\n`;
const TEXT = `# Looking after it

Begin at \`src/main.ts\`, run \`pnpm check\`, and see \`src/<name>.ts\`.

\`\`\`
pnpm check
\`\`\`

## Recipes

### A part

Tried by \`guide.part\`. It is small.

1. \`src/<name>.ts\`: write it, and look at \`src/main.ts\`. Check: \`part.works\`.
2. \`pnpm check\`: run it.
   Check: its own test.

A word at the end.
`;

/** A small repository with a guide, and what the check says of it. */
function guided(t: TestContext, text: string, more: Record<string, string> = {}): string[] {
  const root = scratchDir(t);
  const files = {
    'package.json': JSON.stringify({ scripts: { check: 'node src/main.ts' } }),
    'src/main.ts': '',
    'daemon/test/part/part.test.ts': tested('part.works'),
    'daemon/test/guide/guide.test.ts': tested('guide.part'),
    ...{ [GUIDE]: text, ...more },
  };
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return checkGuide(root).map((f) => `${f.rule}: ${f.note ?? ''}`);
}

test('guide.paths: all that the guide of this commit names is there', () => {
  assert.deepEqual(checkGuide(ROOT), []);
  const recipes = recipesOf(readFileSync(join(ROOT, GUIDE), 'utf8'));
  assert.ok(recipes.length >= 7 && recipes.every((r) => r.steps.length > 1));
});

test('guide.paths: what is not there any more is found', async (t) => {
  assert.deepEqual(guided(t, TEXT), []);
  const changed: [string, string, string[]][] = [
    ['Begin at `src/main.ts`', 'Begin at `src/gone.ts`', ['no-path: src/gone.ts']],
    ['see `src/<name>.ts`', 'see `src/<name>.sql`', ['no-path: src/<name>.sql']],
    ['run `pnpm check`', 'run `pnpm chekc`', ['no-command: pnpm chekc']],
    ['```\npnpm check', '```\npnpm chekc', ['no-command: pnpm chekc']],
    [
      'Check: `part.works`',
      'Check: `part.worked`',
      ['no-test: part.worked', 'step-without-check: A part, step 1'],
    ],
    [' Check: `part.works`', '', ['step-without-check: A part, step 1']],
    ['Tried by `guide.part`. ', '', ['recipe-not-tried: A part', 'test-without-recipe: guide.part']],
    ['`guide.part`', '`guide.whole`', ['no-test: guide.whole', 'test-without-recipe: guide.part']],
    ['## Recipes', '## Others', ['no-recipe: a part "Recipes" with one heading for each']],
  ];
  for (const [from, to, faults] of changed)
    await t.test(`${JSON.stringify(from)} is ${JSON.stringify(to)}`, (one) => {
      assert.ok(TEXT.includes(from));
      assert.deepEqual(guided(one, TEXT.replace(from, to)), faults);
    });

  assert.deepEqual(guided(t, `${TEXT}${'\n'.repeat(250)}.\n`), ['too-long: 270 lines']);
});
