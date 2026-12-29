import type {
  MessageBlock,
  Operation,
  RulesApplyRequest,
  RulesUndoRequest,
  TaskBringBackRequest,
  TaskChangeAnswer,
  TaskList,
  TaskNote,
  TaskUndoRequest,
} from '@xinu/proto';
import type { CommitInfo, HomeRepo } from '../../bots/home-repo.ts';
import { learntOf } from '../../skills/learn/history.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import { type RouteInput, mount } from '../../routes.ts';
import type { Tx } from '../../store/index.ts';
import { listOf, noteOf } from '../../tasks/sheet.ts';
import { available } from '../../tasks/pick/available.ts';
import { spaceOf, taskOf } from '../../tasks/teach/files.ts';
import type { Keep } from '../../tasks/teach/keep.ts';
import { saved } from '../../tasks/teach/teacher.ts';
import { ownMessage } from './vault.ts';

export interface TaughtRoutes {
  home: () => HomeRepo;
  keep: Keep;
  /** The spaces that a bot works in; null for a bot that is not there. */
  spacesOf: (r: Reader, bot: string) => readonly string[] | null;
}
const ok = <R>(response: R): { status: number; response: R } => ({ status: 200, response });

/**
 * "What [bot] can do" and the note of one task that the owner taught. The work that bots give each other is in `tasks.ts`. All else is said to the bot. Taking back, bringing back and removing
 * need the key of the device alone, since each makes a bot do less or restores what the owner said (R-387).
 */
export function mountTaught(o: TaughtRoutes): void {
  const spaces = (r: Reader, bot: string): readonly string[] => {
    const found = o.spacesOf(r, bot);
    if (found === null) throw new XinuError('not_found', 'there is no such bot', { bot });
    return found;
  };
  /** The id of a task of this bot that was there once: what is removed can still be taken back. */
  const present = (t: Tx, bot: string, id: string): boolean => {
    const allowed = spaces(t, bot);
    const view = available(t, o.home());
    const task = taskOf(view, bot, id);
    if (task === null) return false;
    const space = spaceOf(view, bot, task.name);
    if (space === null || !allowed.includes(space)) throw new XinuError('not_found', 'there is no such task');
    return true;
  };
  const at = (t: Tx, p: Record<string, string>): { bot: string; name: string } => {
    const [bot, name] = [p['bot'] ?? '', p['name'] ?? ''];
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) throw new XinuError('not_found', 'there is no such task');
    present(t, bot, name);
    return { bot, name };
  };
  const done = (
    t: Tx,
    bot: string,
    name: string,
    info: Pick<CommitInfo, 'changeId'>,
    change: 'changed' | 'undone' | 'removed',
  ) => {
    saved(t, { bot }, { type: 'receipt', change, version: info.changeId, task: name, lines: [] });
    const gone = !present(t, bot, name);
    return ok<TaskChangeAnswer>({ version: info.changeId, gone });
  };

  mount<RouteInput, TaskList>('GET /tasks/{bot}', {
    handle(t, { params }) {
      const bot = params['bot'] ?? '';
      const works = spaces(t, bot);
      return ok({ ...listOf(t, o.home(), bot, works), learnt: learntOf(t, o.home(), bot, works) });
    },
  });
  mount<RouteInput, TaskNote>('GET /tasks/{bot}/{name}', {
    handle(t, { params }) {
      const { bot, name } = at(t, params);
      return ok(noteOf(t, o.home(), bot, name, spaces(t, bot)));
    },
  });
  mount<RouteInput<Operation>, TaskChangeAnswer>('DELETE /tasks/{bot}/{name}', {
    handle(t, { params }, c) {
      const { bot, name } = at(t, params);
      const { receipt } = o.keep.remove(t, { bot, deviceId: c.deviceId }, name);
      return done(t, bot, name, { changeId: receipt?.version ?? '' }, 'removed');
    },
  });
  mount<RouteInput<TaskUndoRequest>, TaskChangeAnswer>('POST /tasks/{bot}/{name}/undo', {
    handle(t, { params, body }, c) {
      const { bot, name } = at(t, params);
      const { receipt } = o.keep.undo(t, { bot, deviceId: c.deviceId }, name, body.version);
      return done(t, bot, name, { changeId: receipt?.version ?? '' }, 'undone');
    },
  });
  mount<RouteInput<TaskBringBackRequest>, TaskChangeAnswer>('POST /tasks/{bot}/{name}/bring-back', {
    handle(t, { params, body }, c) {
      const { bot, name } = at(t, params);
      return done(
        t,
        bot,
        name,
        o.keep.bringBack(t, { bot, deviceId: c.deviceId }, name, body.version),
        'changed',
      );
    },
  });
  mount<RouteInput<Operation>, TaskChangeAnswer>('DELETE /tasks/{bot}/{name}/lines/{id}', {
    handle(t, { params }, c) {
      const { bot, name } = at(t, params);
      return done(
        t,
        bot,
        name,
        o.keep.removeLine(t, { bot, deviceId: c.deviceId }, name, params['id'] ?? ''),
        'changed',
      );
    },
  });
  mount<RouteInput<RulesUndoRequest>, TaskChangeAnswer>('POST /rules/{bot}/undo', {
    handle(t, { params, body }, c) {
      const bot = params['bot'] ?? '';
      spaces(t, bot);
      const { receipt } = o.keep.undoRule(t, { bot, deviceId: c.deviceId }, body.version);
      return ok({ version: receipt?.version ?? '', gone: true });
    },
  });
  mount<RouteInput<RulesApplyRequest>, TaskChangeAnswer>('POST /rules/{bot}/apply', {
    handle(t, { params, body }, c) {
      const bot = params['bot'] ?? '';
      spaces(t, bot);
      const { threadId } = ownMessage(t, body.messageId, c.deviceId);
      const { text, receipt } = o.keep.applyToAll(t, { bot, deviceId: c.deviceId }, body.version);
      // What it changed stands in the talk with an Undo of its own.
      const blocks: MessageBlock[] = [{ type: 'text', text }, receipt];
      t.putMessage({ role: 'bot', source: 'bot', origin: 'system', threadId, blocks });
      return ok({ version: receipt.version, gone: false });
    },
  });
}
