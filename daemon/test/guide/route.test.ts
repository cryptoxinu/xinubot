import { test } from 'node:test';
import { SIDE_BY_SIDE, doesAsItSays } from './recipe.ts';
import { route } from './recipes/route.ts';

test('guide.route: the recipe does what it says', SIDE_BY_SIDE, doesAsItSays(route));
