import type { Json, TaskAnswer, TaskCancelRequest, TaskRecord, TasksPage, TasksQuery } from '@xinu/proto';
import { type RouteInput, mount } from '../../routes.ts';
import type { Tx } from '../../store/index.ts';
import { Visibility, hidden } from '../private.ts';
import { requireSeen } from '../seen.ts';

export interface TaskRoutes {
  /** Older than `after`, the newest first. */
  older(t: Tx, q: TasksQuery, after: TaskRecord | null): Iterable<TaskRecord>;
  find(t: Tx, id: string): TaskRecord | null;
  /** In the transaction of the request; `ended` follows it. */
  cancel(t: Tx, id: string, by: string): void;
  ended(id: string, by: string): void;
}
const PAGE = 50;

/** What the bots have given each other to do. The owner reads it and can end one; to change one they tell the bot. */
export function mountTasks(o: TaskRoutes): void {
  mount<RouteInput<unknown, TasksQuery>, TasksPage>('GET /tasks', {
    handle(t, { query }, c) {
      const seen = new Visibility(t, c.deviceId);
      const visible = (task: TaskRecord): boolean => seen.object({ task: task as unknown as Json });
      const tasks: TaskRecord[] = [];
      const after = query.after === undefined ? null : o.find(t, query.after);
      // A private task id must give no more of a starting point than an unknown one.
      if (query.after !== undefined && (after === null || !visible(after)))
        return { status: 200, response: { tasks } };
      for (const task of o.older(t, query, after)) {
        if (!visible(task)) continue;
        if (tasks.length === PAGE) return { status: 200, response: { tasks, next: tasks.at(-1)?.id ?? '' } };
        tasks.push(task);
      }
      return { status: 200, response: { tasks } };
    },
  });
  // Only the id is kept with the operation, so that a purge has one place to take the words from.
  mount<RouteInput<TaskCancelRequest>, { id: string }>('POST /tasks/{id}/cancel', {
    handle(t, { params, body }, c) {
      const task = o.find(t, params['id'] ?? '');
      if (task === null || !new Visibility(t, c.deviceId).object({ task: task as unknown as Json }))
        return hidden('task');
      // A task that went to another bot meanwhile keeps its id, and so does one that the same bot has taken once more. The
      // owner has not said that this one is to stop. An app that names no claim is held to what it does name.
      const claim = body.seen?.claimedBy === undefined ? {} : { claimedBy: task.claimedBy };
      requireSeen(body.seen, { toBot: task.toBot, state: task.state, ...claim });
      o.cancel(t, task.id, c.deviceId);
      return { status: 200, response: { id: task.id } };
    },
    after({ id }, c) {
      o.ended(id, c.deviceId);
    },
    present(t, { id }) {
      const task = o.find(t, id) ?? hidden('task');
      return { task } satisfies TaskAnswer as unknown as Json;
    },
  });
}
