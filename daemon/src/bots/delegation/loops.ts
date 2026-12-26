import { createHash } from 'node:crypto';
import type { Labels, Origin } from '@xinu/proto';
import { type Reader, findRun } from '../../engine/rows.ts';
import type { OpenLoop } from '../../memory/types.ts';
import { unionLabels } from '../../store/tx.ts';
import { NONE } from '../../tools/labels.ts';
import { modeBelow } from './limits.ts';
import type { DelegationParts } from './parts.ts';
import { type Task, findTask, tasksWhere, writeTask } from './tasks.ts';

const SHOWN = 5;
const LINE = 160;
const DIGITS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** The same loop is the same task, however often a digest finds it. */
function idFor(of: { bot: string; space: string }, ref: string): string {
  const bytes = createHash('sha256')
    .update(JSON.stringify([of.space, of.bot, ref]))
    .digest();
  return `tsk_${Array.from({ length: 26 }, (_, i) => DIGITS[(bytes[i] ?? 0) & 31] ?? '0').join('')}`;
}

/** What a digest has found that somebody said they would do becomes a task of that bot in that space (rule 37). */
export function keepLoops(
  p: DelegationParts,
  of: { space: string; bot: string; threadId: string },
  loops: readonly OpenLoop[],
): void {
  p.store().tx((t) => {
    for (const l of loops) {
      const id = idFor(of, l.ref);
      if (findTask(t, id) !== null || l.text.trim() === '') continue;
      const { labels, origin } = sourceOf(t, l, of.threadId);
      const who = l.by === 'owner' ? 'The owner said they would' : 'You said you would';
      const task: Task = {
        ...{ id, space: of.space, title: l.text.slice(0, 120), state: 'open', origin, labels },
        ...{ mode: modeBelow(t, 'ask', of.bot), toBot: of.bot, threadId: of.threadId },
        createdAt: p.clock.now(),
        body: {
          ...{ v: 1, attempts: 0, notes: [], loopRef: l.ref },
          text: `${who}: ${l.text}${l.due === undefined ? '' : ` (by ${l.due})`}`,
        },
      };
      writeTask(t, task, of.threadId);
    }
  });
}
/** What memory keeps of it says where it came from; else the talk in which it was said does. */
function sourceOf(r: Reader, l: OpenLoop, threadId: string): { labels: Labels; origin: Origin } {
  const row =
    r.prepare('SELECT labels, origin FROM facts WHERE id = ?').get([l.ref]) ??
    r.prepare("SELECT labels, 'agent' AS origin FROM threads WHERE id = ?").get([threadId]);
  if (row === undefined) return { labels: { ...NONE, private: true, untrusted: true }, origin: 'untrusted' };
  return { labels: JSON.parse(String(row['labels'])) as Labels, origin: row['origin'] as Origin };
}

/** The open tasks of a bot itself. One that memory knows to be over is over here as well. */
export const ownOpen = (r: Reader, of: { bot: string; space: string }): Task[] =>
  tasksWhere(
    r,
    `state = 'open' AND root_run_id IS NULL AND to_bot = ? AND space = ? AND title <> ''
       AND NOT EXISTS (SELECT 1 FROM facts f WHERE f.id = json_extract(tasks.body, '$.loopRef')
         AND (f.valid_to IS NOT NULL OR f.superseded_by IS NOT NULL))
     ORDER BY created_at DESC, id DESC`,
    [of.bot, of.space],
  );

/** The newest open ones, as they stand in every request of a run that nobody else has asked for. */
export function openLoops(r: Reader, runId: string): { openLoops: string; labels: Labels } {
  const run = findRun(r, runId);
  // A bot that was only asked something, or given something, does not tell what it has promised to others (rule 21a).
  if (run === null || run.link !== undefined) return { openLoops: '', labels: NONE };
  const all = ownOpen(r, run).filter((k) => isShownIn(r, k, run.threadId));
  // Words from outside or of another space would mark every talk of this bot, so those are only counted.
  const clean = all.filter((k) => !k.labels.untrusted && k.labels.spaces.every((s) => s === run.space));
  const shown = clean.slice(0, SHOWN);
  if (all.length === 0) return { openLoops: '', labels: NONE };
  const lines = shown.map((k) => `- ${k.title.replace(/\s+/g, ' ').slice(0, LINE)} (${k.id})`);
  const more = all.length - shown.length;
  return {
    openLoops: [...lines, ...(more === 0 ? [] : [`${more} more in task.list`])].join('\n'),
    labels: shown.map((k) => k.labels).reduce(unionLabels, NONE),
  };
}
/** What was said in a chat that one device alone may see stays in that chat. */
export function isShownIn(r: Reader, k: Task, threadId: string): boolean {
  if (k.threadId === undefined || k.threadId === threadId) return true;
  const row = r.prepare('SELECT private_to FROM threads WHERE id = ?').get([k.threadId]);
  return row !== undefined && row['private_to'] === null;
}
