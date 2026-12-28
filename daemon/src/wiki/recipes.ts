import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { plainDocument } from '../plain-yaml.ts';

const FOLDER = [
  join(import.meta.dirname, 'recipes', 'wiki'),
  join(import.meta.dirname, '..', '..', '..', 'recipes', 'wiki'),
].find((dir) => existsSync(dir));

const read = (file: string): string => (FOLDER === undefined ? '' : readFileSync(join(FOLDER, file), 'utf8'));

/** The conventions of a wiki, as they ship. The owner's own stand in `home/`. */
export const shippedConventions = (): string => read('WIKI.md');

/** A file of names with a list of phrases under each. */
export function phraseLists(file: 'never.yaml' | 'triggers.yaml'): Readonly<Record<string, string[]>> {
  const lists = plainDocument(read(file)).doc.toJS() as Record<string, unknown> | null;
  return Object.fromEntries(
    Object.entries(lists ?? {}).map(([name, all]) => [name, Array.isArray(all) ? all.map(String) : []]),
  );
}
