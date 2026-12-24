import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { BotRecipe } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import { RECIPE_FORM, readRecipe } from './recipe.ts';

/** Beside the bundle, and in the source at the top of the repository. */
const FOLDER = [
  join(import.meta.dirname, 'recipes', 'bots'),
  join(import.meta.dirname, '..', '..', '..', 'recipes', 'bots'),
].find((dir) => existsSync(dir));

/** The bots that ship with the daemon, as data. */
export const starters = (): string[] =>
  FOLDER === undefined
    ? []
    : readdirSync(FOLDER)
        .filter((name) => name.endsWith(RECIPE_FORM))
        .map((name) => name.slice(0, -RECIPE_FORM.length))
        .sort();

export function starter(slug: string): BotRecipe {
  if (FOLDER === undefined || !starters().includes(slug))
    throw new XinuError('not_found', 'there is no such starter bot', { field: 'starter' });
  return readRecipe(JSON.parse(readFileSync(join(FOLDER, `${slug}${RECIPE_FORM}`), 'utf8'))).recipe;
}
