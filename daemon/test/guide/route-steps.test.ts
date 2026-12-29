import { test } from 'node:test';
import { SIDE_BY_SIDE, needsEachStep } from './recipe.ts';
import { route } from './recipes/route.ts';

test('guide.route: each step of the recipe is needed', SIDE_BY_SIDE, needsEachStep(route));
