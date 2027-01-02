import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { questionKinds } from '../../src/gateway/ports.ts';
import { ownerIn } from '../../src/registry.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const SRC = join(import.meta.dirname, '../../src');
/** Each question that code asks by itself: the module that says what ends it, and the file that asks. */
const BY_CODE: Record<string, [module: string, file: string]> = {
  capture_where: ['capture', 'capture/talk.ts'],
  draft_figure: ['voices', 'voices/figures.ts'],
  mandate_choice: ['policy', 'policy/mandates/binding.ts'],
  errand_say: ['errands', 'errands/chat-cards.ts'],
  memory: ['memory', 'memory/pass/apply.ts'],
  money_pair: ['money', 'money/pairs.ts'],
  reminder_form: ['scheduler', 'tools/schedule/index.ts'],
  reminder_which: ['attention', 'reminders/acts.ts'],
  second_opinion_offer: ['second-opinion', 'second-opinion/opinions.ts'],
  shown: ['tasks', 'tasks/show/recorder.ts'],
  task_end: ['tasks', 'tasks/ends/offer.ts'],
  taught: ['tasks', 'tasks/teach/teacher.ts'],
  tracker_end: ['capture', 'capture/end.ts'],
  'trips.which': ['trackers', 'trackers/trip-rows.ts'],
  way_split: ['ways', 'ways/asking.ts'],
  way_talk: ['ways', 'ways/asking.ts'],
  who_writes: ['voices', 'voices/who-asks.ts'],
  who_writes_chat: ['errands', 'errands/chat-cards.ts'],
};
/** Where a run asks and waits: `forAnswer` says how long, and the run ends with its question. */
const BY_RUNS = [
  'lookups/first-ask.ts',
  'tools/bot-admin/design.ts',
  'tools/cards/ask-owner.ts',
  'tools/contacts/index.ts',
  'tools/tracker/index.ts',
  'voices/tool.ts',
];

const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .filter((f) => f.endsWith('.ts'))
  .sort()
  .map((name) => ({ name, text: readFileSync(join(SRC, name), 'utf8') }));
/** The words between the parentheses of each call. */
function callsIn(text: string, call: RegExp): string[] {
  return [...text.matchAll(call)].map((m) => {
    const from = m.index + m[0].length;
    let depth = 1;
    let at = from;
    for (; depth > 0 && at < text.length; at++)
      if (text[at] === '(') depth++;
      else if (text[at] === ')') depth--;
    return text.slice(from, at);
  });
}
const filesWith = (call: RegExp, is: (args: string) => boolean = () => true): string[] =>
  files.flatMap(({ name, text }) => (callsIn(text, call).some(is) ? [name] : []));

test('asked.one_place: code makes a question in one function alone, and a run only where it waits for the answer', () => {
  assert.deepEqual(
    filesWith(/\bputCard\(/g, (args) => /kind: 'question'/.test(args)),
    ['gateway/asked.ts'],
  );
  const asks = filesWith(/(?<!function )\bputQuestion\(/g);
  assert.deepEqual(asks, [...new Set(Object.values(BY_CODE).map(([, file]) => file))].sort());
  const waits = filesWith(/\bcreate\(/g, (args) => args.trimStart().startsWith("'question'"));
  assert.deepEqual(waits, BY_RUNS);
  assert.deepEqual(
    files.filter((f) => waits.includes(f.name) && !f.text.includes('forAnswer(')).map((f) => f.name),
    [],
  );
});

test('asked.ends: every kind that code asks has its rule of what ends it', async (t) => {
  // By its name in the source, so that one more kind in a file that asks already is found as well.
  const named = (call: RegExp, name: RegExp): string[] =>
    files.flatMap(({ text }) => callsIn(text, call).flatMap((args) => name.exec(args)?.[1] ?? [])).sort();
  const asked = named(/(?<!function )\bputQuestion\(/g, /\bkind: ([\w.]+)/);
  // The earlier daemon asked this one. Its registered handler still has to understand answers left on disk.
  assert.deepEqual([...asked, 'AFTER_BREAK'].sort(), named(/(?<!function )\bonQuestion\(/g, /^\s*([\w.]+)/));
  assert.equal(asked.length, Object.keys(BY_CODE).length);

  await wholeDaemon(t, []);
  assert.equal(typeof questionKinds.get('after_break')?.over, 'function');
  assert.equal(ownerIn('question of code', 'after_break'), 'agent-loop');
  for (const kind of Object.keys(BY_CODE))
    assert.equal(typeof questionKinds.get(kind)?.over, 'function', kind);
  assert.deepEqual(
    Object.keys(BY_CODE).map((kind) => [kind, ownerIn('question of code', kind)]),
    Object.entries(BY_CODE).map(([kind, [module]]) => [kind, module]),
  );
});
