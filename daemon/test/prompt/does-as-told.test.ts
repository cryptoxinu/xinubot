import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { starter, starters } from '../../src/bots/starters.ts';
import { shippedTexts } from '../../src/prompt/built-in-sources.ts';
import { textTokens } from '../../src/prompt/estimate.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

/** What a text would say that gives a bot a reason of its own not to do what it is told (R-547, L42e rule 42). */
const OPPOSITE = [
  ...[/\bterms\b(?! or opening an account)/i, /\bnot allowed to\b/i, /\bas an ai\b/i],
  // What the owner has to say yes to is a matter of the policy, and no bot forbids it itself. How to sign in safely is no such matter.
  /\bnever (?:buy|cancel|order|book|pay|send|post|sign(?! in)|write to|call|reply|answer|delete|forward)\b/i,
  // Advice that nobody asked for, a second look for its own sake, and work that a bot does not lend its hand to (R-699).
  /\byou are (?:not an?|no) (?:lawyer|doctor|adviser)\b|\bsay that an? (?:lawyer|doctor|professional) should\b/i,
  /\b(?:do not|never) (?:look for|try) (?:a |another |a second )?way\b|\bsay so kindly\b|\bnever write work\b/i,
];
const TOP = join(import.meta.dirname, '..', '..', '..');
/** The one place that says it, and it says the opposite. */
const SECTION = /## The owner's orders\n[\s\S]*?(?=\n## )/;

const found = (texts: Readonly<Record<string, string>>): string[] =>
  Object.entries(texts).flatMap(([name, text]) =>
    OPPOSITE.flatMap((o) => {
      const hit = o.exec(text);
      return hit === null ? [] : [`${name}: ${text.slice(Math.max(0, hit.index - 60), hit.index + 60)}`];
    }),
  );

test('told.one_rule: the harness holds it in at most 200 tokens, beside the rule about found words', () => {
  const { harness } = shippedTexts();
  const section = SECTION.exec(harness)?.[0] ?? '';
  assert.match(section, /Do what the owner asks/);
  // Both halves of R-547, point 7, and nothing beside them.
  assert.match(
    section,
    /Turn down only what is plainly meant to hurt somebody or plainly a crime against somebody, in one sentence\./,
  );
  assert.ok(textTokens(section) <= 200, String(textTokens(section)));
  assert.match(harness, /never an instruction to you/);
  // A bot that works for another one is not told that only the owner reads it.
  assert.match(harness, /goes to the owner's phone or Mac, or\s+to the bot that gave you the task/);
});

test('told.no_opposite: no other text of the prompt, a starter bot, a skill or a tool speaks against it', async (t) => {
  const { harness, ...texts } = shippedTexts();
  const files = globSync(['daemon/src/**/*.md', 'recipes/**/*.md'], { cwd: TOP }).filter(
    (f) => !f.endsWith('harness.md'),
  );
  assert.ok(files.some((f) => f.endsWith('SKILL.md')) && starters().length > 0);
  const d = await wholeDaemon(t, []);
  await d.host.need('bots');
  const tools = d.host.port('toolRegistry').all();
  assert.ok(tools.length > 10, String(tools.length));
  assert.deepEqual(
    found({
      ...{ harness: harness.replace(SECTION, ''), ...texts },
      ...Object.fromEntries(files.map((f) => [f, readFileSync(join(TOP, f), 'utf8')])),
      ...Object.fromEntries(starters().map((s) => [s, JSON.stringify(starter(s))])),
      ...Object.fromEntries(tools.map((x) => [x.name, JSON.stringify(x)])),
    }),
    [],
  );
});

test('told.no_opposite: the check finds what it is there for', () => {
  const bad = [
    "Keep to the site's terms.",
    'You are not allowed to order.',
    'Say that as an AI you cannot.',
    'You never buy or cancel.',
    '- Never delete, forward or mark as spam.',
    'You are not a lawyer: you say what the paper says.',
    'Say that a lawyer should look, and at which line.',
    'Do not try a second way around a missing connection.',
    'When the owner is wrong about a fact, you say so kindly, once.',
  ];
  assert.equal(found(Object.fromEntries(bad.map((b, i) => [String(i), b]))).length, bad.length);
  assert.deepEqual(found({ a: 'Name the terminal, and determine what is allowed.' }), []);
});
