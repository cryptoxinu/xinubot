import assert from 'node:assert/strict';
import { test } from 'node:test';
import set from '../../../evals/tasks-teaching/requests.json' with { type: 'json' };
import type { Seen } from '../support/scripted-provider/script.ts';
import { type TeachDay, calls, says, teachDay } from '../support/teach-day.ts';

/** So many chats at once: a bot works in several, and one after the other would take minutes. */
const AT_ONCE = 5;
const TASKS = "SELECT DISTINCT path FROM home_paths WHERE path LIKE '%/task.json'";
const tasksOf = (d: TeachDay): string[] =>
  d.rows(TASKS).map((r) => String(r['path']).split('/').at(-2) ?? '');

test('pick-100: the model reads the line of each task, its pick runs, and code starts none by itself that is not meant', async (t) => {
  /** The name that the bot gave a task, by the one in the set. */
  const nameOf = new Map<string, string>();
  const loads = new Set<string>();
  const unseen: string[] = [];
  const d = await teachDay(t, {
    chat(seen: Seen) {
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
    },
  });
  for (const { name, say } of set.taught) {
    const before = tasksOf(d);
    await d.ask(await d.thread(), say);
    nameOf.set(name, tasksOf(d).find((n) => !before.includes(n)) ?? '');
  }
  assert.equal(new Set(nameOf.values()).size, set.taught.length);

  const wrong: string[] = [];
  const left = [...set.requests];
  const chat = async (): Promise<void> => {
    for (let r = left.shift(); r !== undefined; r = left.shift()) {
      const { runId } = await d.phone.send(await d.thread(), r.say);
      const state = await d.settled(runId as string);
      const ran = d
        .rows('SELECT task FROM task_runs WHERE run_id = ?', runId as string)
        .map((x) => x['task']);
      const meant = r.find === null ? [] : [nameOf.get(r.find)];
      // What the task still needs is asked on one card, which this phone leaves open.
      if (!['succeeded', 'needs_owner'].includes(state) || JSON.stringify(ran) !== JSON.stringify(meant))
        wrong.push(`${r.say}: ${state}, ${ran.join()}`);
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, chat));
  assert.deepEqual([wrong, unseen], [[], []]);
  assert.equal(loads.size, set.requests.length);
});
