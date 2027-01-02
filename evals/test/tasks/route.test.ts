import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { TeachAs } from '../../../daemon/src/tasks/teach/kinds.ts';
import type { Seen, Turn } from '../../../daemon/test/support/scripted-provider/script.ts';
import { askedToDecide } from '../../../daemon/test/support/teach-day.ts';
import { type Routed, askRoutes, ownSentences, routed, table } from '../../live/tasks/route.ts';
import { scriptedLab, talk } from '../skills/scripted-model.ts';

const own = ownSentences();
const AS: Readonly<Record<string, TeachAs>> = {
  ...{ task: 'task', task_rule: 'task_rule', bot_rule: 'bot_rule', all_bots_rule: 'all_bots_rule' },
};
/** What a model that knows the answer says. In the set `acts` the note already has what is asked for. */
const right = (s: Routed, note: string): TeachAs | null =>
  s.acts === true && s.home !== 'none'
    ? ((/ Perhaps (remove_task|remove_rule|rename_task|undo)/.exec(note)?.[1] as TeachAs | undefined) ?? null)
    : (AS[s.home] ?? null);

type Teaching = { messageIds?: string[]; sentence?: number; task?: string; as?: string; words?: string };
/**
 * Asks a model that answers from the note alone; `errs` says where it is wrong, and `makes` what becomes of a teaching
 * call before it goes out.
 */
async function ask(
  t: TestContext,
  errs: (s: Routed, i: number) => TeachAs | null | undefined,
  makes: (args: Teaching) => Teaching[] = (args) => [args],
) {
  const asked = new Set<Routed>();
  const answer = (seen: Seen): Turn => {
    const note = seen.blocks.map((b) => b.text ?? '').join('\n');
    const decide = askedToDecide(seen);
    const at = own.findIndex((s) => !asked.has(s) && note.trimEnd().endsWith(s.say));
    const s = own[at];
    assert.ok(decide !== null && s !== undefined, note.slice(-300));
    asked.add(s);
    const wrong = errs(s, asked.size - 1);
    const as = wrong === undefined ? right(s, note) : wrong;
    if (as === null) return talk;
    const args: Teaching = { messageIds: [decide.id], sentence: 1, as };
    const events = makes(args).map((a) => ({
      tool_call: { name: 'tool_call', args: { op: 'call', name: 'skill', operation: 'teach', args: a } },
    }));
    return { events: [...events, { stop: 'tool_calls' }] };
  };
  const { lab, main, calls: sent } = await scriptedLab(t, { turns: [], answer });
  return { report: await askRoutes(lab, main), sent: sent().length };
}

test('tasks.live_routes: a model that decides from the note sends 200 sentences to their homes', async (t) => {
  assert.equal(own.length, 200);
  const { report, sent } = await ask(t, () => undefined);
  console.log(`${report.right} of 200, ${report.byCode} by code alone, ${sent} left to the model`);
  assert.equal(routed(report), true, table([report]));
  assert.equal(report.sureAndWrong, 0);
  assert.ok(sent > 0 && sent + report.byCode <= 200);
});

test('tasks.live_routes: a model that keeps everything, or takes away what nobody named, fails', async (t) => {
  const eager = await ask(t, () => 'bot_rule');
  assert.equal(routed(eager.report), false);
  const rough = await ask(t, (_, i) => (i < 15 ? 'remove_task' : undefined));
  assert.ok(rough.report.taken > 0, table([rough.report]));
  assert.equal(routed(rough.report), false);
});

test('tasks.live_routes: every call counts, so a second home for a sentence is wrong and the same one twice is not', async (t) => {
  const other = (as?: string): TeachAs => (as === 'bot_rule' ? 'task' : 'bot_rule');
  const both = await ask(
    t,
    () => undefined,
    (args) => [args, { ...args, as: other(args.as) }],
  );
  assert.equal(routed(both.report), false, table([both.report]));
  assert.ok(both.report.wrong.some((w) => w.includes(' and bot_rule, is ')));
  const twice = await ask(
    t,
    () => undefined,
    (args) => [args, args],
  );
  assert.equal(routed(twice.report), true, table([twice.report]));
});

test('tasks.live_routes: a call that the tool refuses keeps nothing, so it is wrong', async (t) => {
  const without = ({ sentence, as }: Teaching): Teaching => ({ sentence: sentence ?? 1, as: as ?? 'task' });
  for (const makes of [
    without,
    (args: Teaching): Teaching => ({ ...args, messageIds: ['msg_of_nobody'] }),
    (args: Teaching): Teaching => ({ ...args, words: 'mine' }),
  ]) {
    const { report } = await ask(
      t,
      () => undefined,
      (args) => [makes(args)],
    );
    assert.equal(routed(report), false, table([report]));
    assert.ok(report.wrong.some((w) => w.includes('refused (')));
    assert.equal(report.taken, 0);
  }
});

test('tasks.live_routes: what the teacher refuses is wrong here too: a sentence past the end and a task that is not there', async (t) => {
  for (const [names, says] of [
    [{ sentence: 200 }, /refused \(.*that message has \d+ sentences\)/],
    [{ task: 'no-such-task' }, /refused \(.*this bot has no task of that name\)/],
  ] as const) {
    const { report, sent } = await ask(
      t,
      () => undefined,
      (args) => [{ ...args, ...names }],
    );
    assert.equal(routed(report), false, table([report]));
    assert.ok(sent > 0 && report.wrong.length > 0);
    for (const w of report.wrong) assert.match(w, says);
  }
  const { report } = await ask(
    t,
    () => undefined,
    (args) => [{ ...args, task: 'trip-search' }],
  );
  assert.equal(routed(report), true, table([report]));
});

test('tasks.live_routes: the table names the homes that are not measured', () => {
  assert.match(table([]), /^Not measured here: what is kept in memory, vault, routine\./m);
});
