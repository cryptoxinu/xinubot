import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const APPS = join(import.meta.dirname, '../../../apps');
/** A name that stands in the protocol, and in no sentence. */
const IS_NAME = /^[a-z_:]+$/;
/** Words that say on screen what is a file or a folder for us (L27 rule 33). */
const OURS = /\bskills?\b|SKILL\.md/i;

/** Read the text on both sides of an interpolation, and any strings inside the expression itself. */
function found(source: string): string[] {
  const wrong: string[] = [];
  const code = /\/\/[^\n]*|\/\*[^]*?\*\/|"""|"|[()]/g;

  function readCode(start: number, inText: boolean): number {
    code.lastIndex = start;
    let depth = 0;
    for (let token; (token = code.exec(source)) !== null;) {
      const part = token[0];
      if (part === '(') depth++;
      if (part === ')') {
        if (inText && depth === 0) return code.lastIndex;
        depth--;
      }
      if (!part.startsWith('"')) continue;
      let i = code.lastIndex;
      let words = '';
      while (i < source.length && !source.startsWith(part, i)) {
        if (source.startsWith('\\(', i)) {
          i = readCode(i + 2, true);
          words += '\\()';
        } else if (source[i] === '\\') {
          words += source.slice(i, i + 2);
          i += 2;
        } else {
          words += source[i++];
        }
      }
      code.lastIndex = i + part.length;
      if (!OURS.test(words) || (!inText && IS_NAME.test(words))) continue;
      const before = source.slice(source.lastIndexOf('\n', token.index) + 1, token.index);
      if (!/(?:\bid:|\.accessibilityIdentifier\()\s*$/.test(before)) wrong.push(words);
    }
    return source.length;
  }
  readCode(0, false);
  return wrong;
}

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

test('words.no_skill: Swift expressions and identifiers are not shown, but their quoted words can be', () => {
  assert.deepEqual(
    found('WordMenu(id: "plug_in.skill.\\(skill.name)") { Text("For \\(skills.map { name($0) })") }'),
    [],
  );
  assert.deepEqual(found('Text("Holds \\(several(skill.count, "item", "items")) today")'), []);
  assert.deepEqual(found('.accessibilityIdentifier("plug_in.skill.\\(skill.name)")'), []);
  assert.deepEqual(found('Text("\\(count) skills")'), ['\\() skills']);
  assert.deepEqual(found('Text("\\(several(count, "skill", "skills"))")'), ['skill', 'skills']);
  assert.deepEqual(found('Text("""\n\\(skill.name)\nRead SKILL.md\n""")'), ['\n\\()\nRead SKILL.md\n']);
});
