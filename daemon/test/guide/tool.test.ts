import { test } from 'node:test';
import { SIDE_BY_SIDE, doesAsItSays } from './recipe.ts';
import { tool } from './recipes/tool.ts';

test('guide.tool: the recipe does what it says', SIDE_BY_SIDE, doesAsItSays(tool));
