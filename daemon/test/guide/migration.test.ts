import { test } from 'node:test';
import { SIDE_BY_SIDE, follows } from './recipe.ts';
import { migration } from './recipes/migration.ts';

test(
  'guide.migration: the recipe does what it says, and each step is needed',
  SIDE_BY_SIDE,
  follows(migration),
);
