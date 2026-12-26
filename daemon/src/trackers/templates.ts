import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { readTemplate } from './schema.ts';
import type { Template } from './types.ts';
import { folded } from './values.ts';

/** Beside the bundle, and in the source at the top of the repository. */
const FOLDER = [
  join(import.meta.dirname, 'recipes', 'trackers'),
  join(import.meta.dirname, '..', '..', '..', 'recipes', 'trackers'),
].find((dir) => existsSync(dir));
const FORM = '.yaml';

/** The trackers that ship with the daemon, as data. None of them is there before its first row (rule 44). */
export const shippedTemplates = (folder = FOLDER): Template[] =>
  folder === undefined
    ? []
    : readdirSync(folder)
        .filter((name) => name.endsWith(FORM))
        .sort()
        .map((name) => readTemplate(name.slice(0, -FORM.length), readFileSync(join(folder, name), 'utf8')));

/** Whether one of its words stands in this sentence, as a word of its own. */
export function fits(t: Pick<Template, 'when'>, sentence: string): boolean {
  const words = ` ${folded(sentence).replace(/[^\p{L}\p{N}]+/gu, ' ')} `;
  return t.when.some((w) => {
    const said = w.replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    return said !== '' && words.includes(` ${said} `);
  });
}
