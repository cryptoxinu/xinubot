import { test } from 'node:test';
import { SIDE_BY_SIDE, doesAsItSays } from './recipe.ts';
import { migration } from './recipes/migration.ts';

test('guide.migration: the recipe does what it says', SIDE_BY_SIDE, doesAsItSays(migration));
