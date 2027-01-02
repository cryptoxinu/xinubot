import { existsSync, globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Finding, ROOT, isMain, report } from './lib.ts';

/**
 * The guide for whoever comes back to this code in a year (L95). It names things and copies none, so all that can grow
 * old in it is a name: `pnpm check:guide` looks for each. That the recipes work is tried in `daemon/test/guide/`.
 */
export const GUIDE = 'docs/MAINTAIN.md';
const MOST_LINES = 250;
const RECIPES = 'Recipes';

export interface Recipe {
  title: string;
  line: number;
  /** The test that follows it. */
  test?: string;
  steps: { says: string; check: string }[];
}

interface Line {
  text: string;
  n: number;
}
/** The lines below a heading of this level, up to the next one of the same or a higher level. */
function below(lines: readonly Line[], level: number): { title: string; line: number; body: Line[] }[] {
  const parts: { title: string; line: number; body: Line[] }[] = [];
  let open = false;
  for (const line of lines) {
    const [, marks = '', title = ''] = /^(#+) (.+)$/.exec(line.text) ?? [];
    if (marks.length === level) parts.push({ title, line: line.n, body: [] });
    if (marks !== '' && marks.length <= level) open = marks.length === level;
    else if (open) parts.at(-1)?.body.push(line);
  }
  return parts;
}
const linesOf = (text: string): Line[] => text.split('\n').map((line, i) => ({ text: line, n: i + 1 }));
const spansIn = (text: string): string[] => [...text.matchAll(/`([^`\n]+)`/g)].map(([, span = '']) => span);

/** "1. `<path or command>`: what to do there. Check: `<command or test>`." */
export function recipesOf(guide: string): Recipe[] {
  const part = below(linesOf(guide), 2).find((p) => p.title === RECIPES);
  return below(part?.body ?? [], 3).map(({ title, line, body }) => {
    const text = body.map((l) => l.text).join('\n');
    const test = /^Tried by `([^`]+)`/m.exec(text)?.[1];
    const steps = text
      .split(/^(?=\d+\. )/m)
      .slice(1)
      .map((item) => {
        const [step = ''] = item.split('\n\n');
        const [does = '', check = ''] = step.split(/\bCheck: /);
        return {
          says: spansIn(does)[0] ?? '',
          check: spansIn(check)[0] ?? check.replace(/\.\s*$/, '').trim(),
        };
      });
    return { title, line, steps, ...(test === undefined ? {} : { test }) };
  });
}

export const testFiles = (root: string): string[] =>
  globSync('{proto,daemon,cli,evals,tools,relay}/test/**/*.test.ts', { cwd: root }).sort();
/** The files that have a test with this name. */
export function filesOfTest(root: string, name: string): string[] {
  const named = new RegExp(`\\btest\\(\\s*['"\`]${name.replaceAll('.', '\\.')}[:\\s'"\`]`);
  return testFiles(root).filter((path) => named.test(readFileSync(join(root, path), 'utf8')));
}

const OWN = 'its own test';
const PATH = /^[\w.@*{},<>-]+(?:\/[\w.@*{},<>-]+)*\/?$/;
const FILE = /\.(?:ts|json|md|ya?ml|swift|sql|sh|txt)$/;
const TEST = /^[a-z][a-z_]*(?:\.[a-z][a-z_]*)+$/;

/** What is not there of what a code span names; null for one that names nothing of ours. */
function missing(root: string, span: string, scripts: ReadonlySet<string>): string | null {
  const [, script] = /^pnpm ([\w:]+)/.exec(span) ?? [];
  if (script !== undefined) return script === 'install' || scripts.has(script) ? null : 'no-command';
  // What a release leaves behind is there from the first one on, and a folder without a file is in no commit.
  if (/^releases\//.test(span)) return null;
  if (PATH.test(span) && (span.includes('/') || FILE.test(span))) {
    const isThere = /[<*{]/.test(span)
      ? globSync(span.replaceAll(/<[^>]+>/g, '*'), { cwd: root }).length > 0
      : existsSync(join(root, span));
    return isThere ? null : 'no-path';
  }
  return TEST.test(span) && filesOfTest(root, span).length === 0 ? 'no-test' : null;
}

/** Everything that is wrong with the guide of this tree. */
export function checkGuide(root: string): Finding[] {
  if (!existsSync(join(root, GUIDE))) return [{ rule: 'no-guide', file: GUIDE }];
  const text = readFileSync(join(root, GUIDE), 'utf8');
  const lines = linesOf(text.trimEnd());
  const say = (rule: string, line: number, note: string): Finding => ({ rule, file: GUIDE, line, note });
  const { scripts } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { scripts: object };
  const names = new Set(Object.keys(scripts));
  const found = lines.length > MOST_LINES ? [say('too-long', MOST_LINES, `${lines.length} lines`)] : [];

  let isCode = false;
  for (const { text: line, n } of lines) {
    if (line.startsWith('```')) isCode = !isCode;
    const spans = isCode ? [...line.matchAll(/^pnpm [\w:]+/g)].map(([command]) => command) : spansIn(line);
    for (const span of spans) {
      const rule = missing(root, span, names);
      if (rule !== null) found.push(say(rule, n, span));
    }
  }

  const recipes = recipesOf(text);
  if (recipes.length === 0) found.push(say('no-recipe', 1, `a part "${RECIPES}" with one heading for each`));
  for (const { title, line, test, steps } of recipes) {
    if (test === undefined) found.push(say('recipe-not-tried', line, title));
    if (steps.length === 0) found.push(say('recipe-without-steps', line, title));
    for (const [i, { says, check }] of steps.entries()) {
      const isKnown = check.startsWith('pnpm ') || check === OWN || filesOfTest(root, check).length > 0;
      if (says === '' || !isKnown) found.push(say('step-without-check', line, `${title}, step ${i + 1}`));
    }
  }
  // A recipe that left the guide leaves no test behind.
  for (const path of testFiles(root).filter((p) => p.startsWith('daemon/test/guide/')))
    for (const [, name = ''] of readFileSync(join(root, path), 'utf8').matchAll(/\btest\(\s*'(guide\.\w+)/g))
      if (!text.includes(`\`${name}\``)) found.push({ rule: 'test-without-recipe', file: path, note: name });
  return found;
}

if (isMain(import.meta.url)) report('check:guide', checkGuide(ROOT));
