import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Turn } from '../../../daemon/test/support/scripted-provider/script.ts';
import { type Said, passed, table } from '../../live/skills/find.ts';
import { LOOKUPS, askLookups, pickedBy } from '../../live/skills/lookups.ts';
import { scriptedLab, talk } from './scripted-model.ts';

const call = (name: string, args: Record<string, string>): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});
const web = (s: Said): Turn => call('web_search', { op: 'search', query: s.say });
/** A bot that looks for a tool with the words of the owner, when the question is for one. */
const looks = (s: Said): Turn =>
  s.find === null ? web(s) : call('tool_search', { query: WORDS[s.find] ?? '' });
const WORDS: Record<string, string> = { weather: 'weather forecast', places: 'place opening hours' };

async function ask(t: TestContext, answer: (s: Said) => Turn) {
  const order = [...LOOKUPS.filter((s) => s.find !== null), ...LOOKUPS.filter((s) => s.find === null)];
  const { lab, main, calls } = await scriptedLab(t, { turns: order.map(answer) });
  return { report: await askLookups(lab, main), calls: calls() };
}

test('lookups.live_set: a model that looks for the tool passes, and it is told of it before it searches the web', async (t) => {
  const { report, calls } = await ask(t, looks);
  assert.equal(passed(report), true, table([report]));
  assert.deepEqual([report.asked, report.meant, report.none], [18, 12, 6]);
  assert.ok(
    calls.every((c) => c.body.includes('For weather, hours and nearby places look here before web_search')),
  );
});

test('lookups.live_set: a web search in the place of the tool fails, and so does the tool for everything', async (t) => {
  const lazy = await ask(t, web);
  assert.deepEqual([lazy.report.right, lazy.report.another, passed(lazy.report)], [0, 12, false]);
  const eager = await ask(t, (s) => call('tool_search', { query: WORDS[s.find ?? 'weather'] ?? '' }));
  assert.deepEqual([eager.report.quiet, passed(eager.report)], [0, false]);
  const silent = await ask(t, () => talk);
  assert.deepEqual([silent.report.right, silent.report.quiet], [0, 6]);
  assert.equal(pickedBy('tool_call', { name: 'weather' }), 'weather');
  assert.equal(pickedBy('tool_search', { query: 'write a mail' }), null);
});
