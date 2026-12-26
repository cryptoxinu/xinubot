import { test } from 'node:test';
import { SIDE_BY_SIDE, follows } from './recipe.ts';
import { model } from './recipes/model.ts';
import { page } from './recipes/page.ts';
import { skill } from './recipes/skill.ts';
import { starter } from './recipes/starter.ts';
import { onTrial } from './recipes/switch.ts';
import { tool } from './recipes/tool.ts';

test('guide.skill: the recipe does what it says, and each step is needed', SIDE_BY_SIDE, follows(skill));
test('guide.starter: the recipe does what it says, and each step is needed', SIDE_BY_SIDE, follows(starter));
test('guide.model: the recipe does what it says, and each step is needed', SIDE_BY_SIDE, follows(model));
test('guide.page: the recipe does what it says, and each step is needed', SIDE_BY_SIDE, follows(page));
test('guide.switch: the recipe does what it says, and each step is needed', SIDE_BY_SIDE, follows(onTrial));
test('guide.tool: the recipe does what it says, and each step is needed', SIDE_BY_SIDE, follows(tool));
