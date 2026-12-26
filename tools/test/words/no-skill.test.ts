import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const APPS = join(import.meta.dirname, '../../../apps');
/** Texts between quotes, those over several lines included. */
const LITERALS = /"""[^]*?"""|"(?:\\.|[^"\\\n])*"/g;
/** A name that stands in the protocol, and in no sentence. */
const IS_NAME = /^[a-z_:]+$/;
/** Words that say on screen what is a file or a folder for us (L27 rule 33). */
const OURS = /\bskills?\b|SKILL\.md/i;

const found = (source: string): string[] =>
  (source.match(LITERALS) ?? [])
    .map((x) => x.replaceAll(/^"+|"+$/g, ''))
    .filter((x) => OURS.test(x) && !IS_NAME.test(x));

test('words.no_skill: neither app says "skill" or the name of its file', () => {
  const files = globSync('**/Sources/**/*.swift', { cwd: APPS }).filter((f) => !f.includes('/Testing/'));
  assert.ok(files.length > 100, 'the sources of the apps are there');
  const wrong = files.flatMap((f) =>
    found(readFileSync(join(APPS, f), 'utf8')).map((words) => `${f}: ${words}`),
  );
  assert.deepEqual(wrong, []);
});

test('words.no_skill: a sentence with the word is found, and a name of the protocol is none', () => {
  assert.deepEqual(found('Text("Keep this skill?") + Text("SKILL.md")'), ['Keep this skill?', 'SKILL.md']);
  assert.deepEqual(found('case "skill": rule.key.hasPrefix("skill:")'), []);
});
