import { test } from 'node:test';
import { SIDE_BY_SIDE, needsEachStep } from './recipe.ts';
import { tool } from './recipes/tool.ts';

test('guide.tool: each step of the recipe is needed', SIDE_BY_SIDE, needsEachStep(tool));
