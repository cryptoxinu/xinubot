import { test } from 'node:test';
import { SIDE_BY_SIDE, follows } from './recipe.ts';
import { route } from './recipes/route.ts';

test('guide.route: the recipe does what it says, and each step is needed', SIDE_BY_SIDE, follows(route));
