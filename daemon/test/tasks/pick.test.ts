import assert from 'node:assert/strict';
import { test } from 'node:test';
import set from '../../../evals/tasks-teaching/requests.json' with { type: 'json' };
import type { Seen } from '../support/scripted-provider/script.ts';
import { type TeachDay, calls, decidesBy, says, teachDay } from '../support/teach-day.ts';

/** So many chats at once: a bot works in several, and one after the other would take minutes. */
const AT_ONCE = 5;
const TASKS = "SELECT DISTINCT path FROM home_paths WHERE path LIKE '%/task.json'";
const tasksOf = (d: TeachDay): string[] =>
  d.rows(TASKS).map((r) => String(r['path']).split('/').at(-2) ?? '');

/*
 * The model here has the answers. So this proves what lies around a pick: that every request holds the line of each task,
 * that the picked task runs, and that code starts none by itself. How well a model picks is asked of real ones, in the
 * suite `task-picks` of `live.yml`.
 */
test('pick-around: each request has the line of every task, the task that is picked runs, and code starts none by itself', async (t) => {
  /** The name that the bot gave a task, by the one in the set. */
  const nameOf = new Map<string, string>();
  const idOf = new Map<string, string>();
  const loads = new Set<string>();
  const unseen: string[] = [];
  /** Of what teaches here it says so, and of a request that it is none. */
  const teaches = (words: string): { as: string } | null =>
    set.taught.some((x) => x.say.startsWith(words.slice(0, 40))) ? { as: 'task' } : null;
  const d = await teachDay(t, {
    chat: decidesBy(teaches, (seen: Seen) => {
      const all = JSON.stringify(seen);
      const asked = set.requests.find((r) => all.includes(JSON.stringify(r.say).slice(1, -1)));
      if (asked === undefined || loads.has(asked.say)) return says('Here it is.');
      loads.add(asked.say);
      for (const { name, say } of set.taught) {
        const [when = ''] = say.split(',');
        if (!all.includes(nameOf.get(name) ?? '-') || !all.includes(when))
          unseen.push(`${asked.say}: ${name}`);
      }
      if (asked.find === null) return says('Here it is.');
      const args = { name: nameOf.get(asked.find) ?? '' };
      return calls('tool_call', { op: 'call', name: 'skill', operation: 'load', args });
    }),
  });
  for (const { name, say } of set.taught) {
    const before = tasksOf(d);
    await d.ask(await d.thread(), say);
    const made = tasksOf(d).find((n) => !before.includes(n)) ?? '';
    nameOf.set(name, made);
    idOf.set(name, d.task(made)?.id ?? '');
  }
  assert.equal(new Set(nameOf.values()).size, set.taught.length);

  const wrong: string[] = [];
  const why = (runId: string): string => {
    const said = d.rows('SELECT state_reason FROM runs WHERE id = ?', runId)[0]?.['state_reason'];
    return typeof said === 'string' ? said : '';
  };
  const left = [...set.requests];
  const chat = async (): Promise<void> => {
    for (let r = left.shift(); r !== undefined; r = left.shift()) {
      const { runId } = await d.phone.send(await d.thread(), r.say);
      const state = await d.settled(runId as string);
      const ran = d
        .rows('SELECT task FROM task_runs WHERE run_id = ?', runId as string)
        .map((x) => x['task']);
      const meant = r.find === null ? [] : [idOf.get(r.find)];
      // What the task still needs is asked on one card, which this phone leaves open.
      if (!['succeeded', 'needs_owner'].includes(state) || JSON.stringify(ran) !== JSON.stringify(meant))
        wrong.push(`${r.say}: ${state} ${why(runId as string)}, ${ran.join()}`);
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, chat));
  assert.deepEqual([wrong, unseen], [[], []]);
  // A plain reminder is made by code, so no model is asked and none of the tasks can be picked for it.
  const unasked = set.requests.map((r) => r.say).filter((say) => !loads.has(say));
  assert.deepEqual(unasked, ['Remind me to call the bank at three.']);
});
