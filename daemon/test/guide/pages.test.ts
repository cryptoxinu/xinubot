import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const SOURCES = join(import.meta.dirname, '../../../apps/shared/Packages/XinuFeatures/Sources');

/** The compiler says nothing about a page that was forgotten in the list, or that nobody can reach. */
test('guide.pages: every page of the apps is registered, and something opens it', () => {
  const files = globSync('**/*.swift', { cwd: SOURCES }).map((path) => ({
    path,
    text: readFileSync(join(SOURCES, path), 'utf8'),
  }));
  const list = files.find((f) => f.path === 'Registry/Registrations.swift')?.text ?? '';
  const registered = [...list.matchAll(/\.surface\((\w+)\.self\)/g)].map(([, name = '']) => name);
  const pages = files.flatMap(({ path, text }) =>
    [...text.matchAll(/\benum (\w+): Surface \{\s+(?:\w+ )*static let id = "([^"]+)"/g)].map(
      ([, name = '', id = '']) => ({ name, id, path }),
    ),
  );
  assert.ok(pages.length > 0, 'the pages are written in another way now');
  const opens = ({ name, id, path }: (typeof pages)[number]): boolean =>
    files.some((f) =>
      // The button of a card can stand in the file of the page that it opens.
      f.path === path
        ? f.text.includes(`surface: ${name}.id`)
        : f.text !== list && (f.text.includes(`${name}.`) || f.text.includes(`"${id}"`)),
    );
  assert.deepEqual(
    [
      ...registered
        .filter((name) => !pages.some((p) => p.name === name))
        .map((name) => `${name} is registered and nowhere written`),
      ...pages.filter((p) => !registered.includes(p.name)).map((p) => `${p.name} is not registered`),
      ...pages.filter((p) => !opens(p)).map((p) => `nothing opens ${p.name}`),
    ],
    [],
  );
});
