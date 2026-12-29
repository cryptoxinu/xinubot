import { test } from 'node:test';
import { SIDE_BY_SIDE, needsEachStep } from './recipe.ts';
import { migration } from './recipes/migration.ts';

test('guide.migration: each step of the recipe is needed', SIDE_BY_SIDE, needsEachStep(migration));
