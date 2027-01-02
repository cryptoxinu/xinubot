import type { JsonObject, Labels, MessageBlock, Mode, Origin, TaskRecord } from '@xinu/proto';
import { type Reader, runsWhere } from '../../engine/rows.ts';
import type { Run } from '../../engine/types.ts';
import type { Row, Tx } from '../../store/index.ts';
import { REMOVED } from '../../store/purge.ts';
import { unionLabels } from '../../store/tx.ts';

/** `tasks.body`. Code alone writes it. */
export interface TaskBody {
  v: 1;
  text: string;
  /** How often a run took it and ended without a result. */
  attempts: number;
  budgetMicro?: number;
  /** A message of the owner that was passed on as it is. */
  forwardedMessageId?: string;
  /** What the owner asked for, as every send for it names it (rule 42). */
  requestRef?: string;
  /** Of an open loop: what memory keeps of it. Once that is over, the loop is too. */
  loopRef?: string;
  notes: { at: number; bot: string; origin: Origin; text: string }[];
  report?: { state: string; runId: string; text: string };
}
export interface Task {
  id: string;
  space: string;
  title: string;
  body: TaskBody;
  state: TaskRecord['state'];
  origin: Origin;
  labels: Labels;
  mode: Mode;
  /** Set once it was handed on: the root of the run that did. */
  rootRunId?: string;
  fromBot?: string;
  toBot?: string;
  claimedBy?: string;
  leaseUntil?: number;
  threadId?: string;
  createdAt: number;
}

const maybe = <K extends string, V>(name: K, v: V | null | undefined): Partial<Record<K, V>> =>
  v === null || v === undefined ? {} : ({ [name]: v } as Partial<Record<K, V>>);
const text = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/** A purge leaves nothing of the words. */
function bodyOf(stored: string): TaskBody {
  return stored === '' ? { v: 1, text: '', attempts: 0, notes: [] } : (JSON.parse(stored) as TaskBody);
}
export const taskOfRow = (r: Row): Task => ({
  ...{ id: String(r['id']), space: String(r['space']), title: String(r['title']) },
  ...{ body: bodyOf(String(r['body'])), state: r['state'] as Task['state'], origin: r['origin'] as Origin },
  ...{ labels: JSON.parse(String(r['labels'])) as Labels, mode: r['mode'] as Mode },
  createdAt: Number(r['created_at']),
  ...(maybe('rootRunId', text(r['root_run_id'])) as { rootRunId?: string }),
  ...(maybe('fromBot', text(r['from_bot'])) as { fromBot?: string }),
  ...(maybe('toBot', text(r['to_bot'])) as { toBot?: string }),
  ...(maybe('claimedBy', text(r['claimed_by'])) as { claimedBy?: string }),
  ...(maybe('leaseUntil', r['lease_until'] === null ? null : Number(r['lease_until'])) as {
    leaseUntil?: number;
  }),
  ...(maybe('threadId', text(r['thread_id'])) as { threadId?: string }),
});
export const recordOfTask = (k: Task): TaskRecord => ({
  ...{ id: k.id, space: k.space, title: k.title, body: k.body as unknown as JsonObject },
  ...{ state: k.state, origin: k.origin, mode: k.mode, createdAt: k.createdAt },
  ...maybe('fromBot', k.fromBot),
  ...maybe('toBot', k.toBot),
  ...maybe('claimedBy', k.claimedBy),
  ...maybe('leaseUntil', k.leaseUntil),
  ...maybe('threadId', k.threadId),
});

export const tasksWhere = (r: Reader, where: string, p: readonly (string | number | null)[] = []): Task[] =>
  r
    .prepare(`SELECT * FROM tasks WHERE ${where}`)
    .all([...p])
    .map(taskOfRow);
export const findTask = (r: Reader, id: string): Task | null => tasksWhere(r, 'id = ?', [id])[0] ?? null;

/**
 * Writes a task as it is now, new or not, and tells the clients. `thread`: the talk that its new words come from, which is
 * not the one of its own that it is worked on in when another bot has given it.
 */
export function writeTask(t: Tx, k: Task, thread: string | null): void {
  const row: Record<string, string | number | null> = {
    ...{ id: k.id, space: k.space, title: t.clean(k.title, thread) },
    ...{
      body: JSON.stringify(t.cleanJson(k.body as unknown as JsonObject, thread)),
      state: k.state,
      origin: k.origin,
    },
    ...{ labels: JSON.stringify(k.labels), spaces: JSON.stringify(spacesOf(k)), mode: k.mode },
    ...{ root_run_id: k.rootRunId ?? null, from_bot: k.fromBot ?? null, to_bot: k.toBot ?? null },
    ...{ claimed_by: k.claimedBy ?? null, lease_until: k.leaseUntil ?? null },
    ...{ thread_id: k.threadId ?? null, created_at: k.createdAt },
  };
  const columns = Object.keys(row);
  const changes = columns.filter((c) => c !== 'id' && c !== 'created_at');
  t.prepare(
    `INSERT INTO tasks (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})
     ON CONFLICT (id) DO UPDATE SET ${changes.map((c) => `${c} = excluded.${c}`).join(', ')}`,
  ).run(Object.values(row));
  const now = findTask(t, k.id);
  if (now === null) return;
  t.append({
    type: 'task.changed',
    ...(now.threadId === undefined ? {} : { threadId: now.threadId }),
    payload: { task: recordOfTask(now) },
  });
}
const spacesOf = (k: Task): string[] => [...new Set([k.space, ...k.labels.spaces])].sort();
export const markedWith = (k: Task, l: Labels): Task => ({ ...k, labels: unionLabels(k.labels, l) });

/** The title of a task that is a message of the owner and nothing more. */
export const FORWARDED = 'Forwarded message';
const NAMED = 60;
/** The title of one that got none. */
export const firstLine = (text: string): string => {
  const line = text.trim().split('\n')[0] ?? '';
  return line.length > NAMED ? `${line.slice(0, NAMED - 1)}…` : line;
};
export const notesOf = (notes: TaskBody['notes']): string =>
  `Notes:\n${notes.map((n) => `- ${n.text}`).join('\n')}`;
/** What was written for the bot that has it: the title, unless code made it from the rest, the text and the notes. */
export function writtenIn({ title, body: { text, notes, forwardedMessageId } }: Task): string {
  const isMade = title === firstLine(text) || (title === FORWARDED && forwardedMessageId !== undefined);
  return [...(isMade ? [] : [title]), text, ...(notes.length === 0 ? [] : [notesOf(notes)])]
    .filter((s) => s !== '')
    .join('\n\n');
}
/**
 * The message of the owner that was passed on. Null when there is none, when it was purged, and when the owner has said
 * since that the device it came from was never theirs.
 */
export function forwardedTo(r: Reader, { body }: Task): { id: string; blocks: MessageBlock[] } | null {
  const id = body.forwardedMessageId;
  if (id === undefined) return null;
  const row = r
    .prepare(
      `SELECT blocks FROM messages m WHERE id = ?
         AND NOT EXISTS (SELECT 1 FROM devices x WHERE x.id = m.device_id AND x.disowned_at IS NOT NULL)`,
    )
    .get([id]);
  const blocks = row === undefined ? [] : (JSON.parse(String(row['blocks'])) as MessageBlock[]);
  const isGone = blocks.every((b) => b.type === 'text' && b.text === REMOVED);
  return isGone ? null : { id, blocks };
}
/** Whether anything is left of what it is about. */
export const hasWords = (r: Reader, k: Task): boolean => writtenIn(k) !== '' || forwardedTo(r, k) !== null;

export const isHandedOn = (k: Task): boolean => k.rootRunId !== undefined;
/** So often a task may end without a result. After that it wakes nobody any more. */
export const MOST_ATTEMPTS = 2;
export const isGivenUp = (k: Task): boolean =>
  isHandedOn(k) && k.state === 'open' && k.body.attempts >= MOST_ATTEMPTS;
/** The runs that were woken for a task, the first one first. */
export const runsFor = (r: Reader, k: Task): Run[] =>
  !isHandedOn(k) || k.threadId === undefined
    ? []
    : runsWhere(r, "thread_id = ? AND link = 'handoff'", [k.threadId]);
export function without<K extends keyof Task>(task: Task, ...keys: K[]): Omit<Task, K> {
  return Object.fromEntries(Object.entries(task).filter(([k]) => !keys.includes(k as K))) as Omit<Task, K>;
}
