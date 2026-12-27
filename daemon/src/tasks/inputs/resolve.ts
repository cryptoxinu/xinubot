import type { Reader } from '../../engine/rows.ts';
import { ownerZone } from '../../engine/zone.ts';
import { type Day, dayIn } from '../../memory/dates.ts';
import type { Labels, MessageBlock } from '@xinu/proto';
import type { TaskInput, TaskJson } from '../schema/types.ts';
import { inputWords, listed } from '../teach/receipt.ts';
import { saidIn } from '../teach/said.ts';
import { type Read, movedBy, readIn, shiftIn } from './values.ts';

export type From = 'message' | 'thread' | 'memory' | 'calendar' | 'trips' | 'default' | 'answer';
export interface InputValue {
  name: string;
  value: string;
  from: From;
}
export interface Resolved {
  inputs: InputValue[];
  /** What the task needs and nobody has said, and what was said so that it can mean two things, in the order of the task. */
  missing: string[];
}
const EARLIER = 5;
/** What was said longer ago was said for another time. */
const AGE_MS = 86_400_000;

interface Words {
  words: string;
  day: Day;
}
/**
 * The owner's own words of this run, and then of the thread from the newest back. What a device said that is not known to be
 * theirs is none of them (R-541).
 */
function wordsOf(
  r: Reader,
  threadId: string,
  runId: string,
): { now: Words[]; before: Words[]; today: Day | null } {
  const zone = ownerZone(r);
  const rows = r
    .prepare(
      `SELECT m.id, m.blocks, m.run_id, m.created_at FROM messages m
         JOIN devices d ON d.id = m.device_id AND d.kind IN ('phone', 'mac') AND d.is_owners = 1
       WHERE m.thread_id = ? AND m.role = 'owner' AND m.origin = 'owner' ORDER BY m.n DESC LIMIT 20`,
    )
    .all([threadId])
    .map((m) => ({
      mine: m['run_id'] === null || m['run_id'] === runId,
      at: Number(m['created_at']),
      words: saidIn(String(m['id']), JSON.parse(String(m['blocks'])) as MessageBlock[]).words,
      day: dayIn(Number(m['created_at']), zone),
    }));
  const now = rows.filter((x) => x.mine);
  const at = now[0]?.at ?? rows[0]?.at ?? 0;
  const before = rows.filter((x) => !x.mine && x.at >= at - AGE_MS).slice(0, EARLIER);
  return { now, before, today: rows.length === 0 ? null : dayIn(at, zone) };
}

const GENERAL = new Set(
  'place places date dates day days number amount money name person text choice from to where when which destination city'.split(
    ' ',
  ),
);
/** A row that the owner said and this bot may know, whose predicate is what the input is called: "home airport". */
function remembered(r: Reader, i: TaskInput, w: { bot: string; space: string }): string | null {
  const name = i.name
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  if (name.split(' ').every((x) => GENERAL.has(x))) return null;
  const rows = r
    .prepare(
      `SELECT value FROM facts WHERE origin = 'owner' AND valid_to IS NULL AND unsure = 0 AND subject = 'owner' COLLATE NOCASE
         AND sensitivity = 'normal' AND vault_ref IS NULL
         AND replace(replace(lower(predicate), '_', ' '), '/', ' ') = ? AND scope IN ('owner', ?, ?)
         AND (known_to IS NULL OR EXISTS (SELECT 1 FROM json_each(known_to) WHERE value = ?))
         AND id NOT IN (SELECT x.value FROM tombstones t, json_each(t.match, '$.refs') x)`,
    )
    .all([name, `space:${w.space}`, `bot:${w.bot}@${w.space}`, w.bot]);
  return rows.length === 1 ? String(rows[0]?.['value']) : null;
}

/**
 * The inputs of a task for one run, each from the first of these that has it: the message, the thread, a row of memory
 * that the owner said, and what the task assumes in their words (R-375, point 3). `known` is what they answered before.
 */
export function resolveInputs(
  r: Reader,
  task: Pick<TaskJson, 'title' | 'inputs'>,
  w: { bot: string; space: string; threadId: string; runId: string },
  known: readonly InputValue[] = [],
): Resolved {
  const { now, before, today } = wordsOf(r, w.threadId, w.runId);
  /** A day that is over is no answer to "when", wherever it was found. */
  const isOver = (i: TaskInput, value: string): boolean => {
    if (today === null || (i.type !== 'date' && i.type !== 'days')) return false;
    const last = /(\d{4}-\d{2}-\d{2})$/u.exec(value)?.[1];
    return last !== undefined && last < today;
  };
  const inputs: InputValue[] = [];
  const missing: string[] = [];
  // "Restaurant, please": what the task is called is no value for it.
  const title = new RegExp(
    `(?<![\\p{L}\\p{N}])${RegExp.escape(task.title)}(?![\\p{L}\\p{N}])[\\s,:;-]*`,
    'giu',
  );
  const find = (i: TaskInput, from: readonly Words[]): Read => {
    for (const { words, day } of from) {
      const read = readIn(i, words.replace(title, ' ').trim(), day);
      // What was said before a message that leaves it open may be what that message has changed.
      if (read.isDoubtful || (read.value !== null && !isOver(i, read.value))) return read;
    }
    return { value: null, isDoubtful: false };
  };
  /** The days of an earlier message, moved by every message since. Null: this message moves nothing. */
  const moved = (i: TaskInput): string | null => {
    const shifts = now.map((x) => shiftIn(x.words)).filter((n) => n !== null);
    if ((i.type !== 'days' && i.type !== 'date') || shifts.length === 0) return null;
    let days = shifts.reduce((sum, n) => sum + n, 0);
    for (const { words, day } of before) {
      const { value, isDoubtful } = readIn(i, words.replace(title, ' ').trim(), day);
      if (isDoubtful) return null;
      if (value !== null) return movedBy(value, days);
      days += shiftIn(words) ?? 0;
    }
    return null;
  };
  for (const i of task.inputs) {
    const given = known.find((k) => k.name === i.name && k.from === 'answer');
    const said = find(i, now);
    // "900 euros or 1,200 euros": they did speak of it, so neither the thread nor what the task assumes answers for them.
    if (given === undefined && said.isDoubtful) {
      missing.push(i.name);
      continue;
    }
    const sources: [From, () => string | null][] = [
      ['answer', () => given?.value ?? null],
      ['message', () => said.value],
      // "And a day earlier?" moves the days that were said before it.
      ['message', () => moved(i)],
      ['thread', () => (i.type === 'text' ? null : find(i, before).value)],
      ['memory', () => remembered(r, i, w)],
      ['default', () => i.assume?.value ?? null],
    ];
    const found = sources
      .map(([from, get]) => ({ from, value: get() }))
      .find((x) => x.value !== null && (x.from === 'answer' || !isOver(i, x.value)));
    if (found?.value != null) inputs.push({ name: i.name, value: found.value, from: found.from });
    else if (i.required) missing.push(i.name);
  }
  return { inputs, missing };
}

/** Where the values come from: of the owner's own words here, or also from what a bot remembers, which is private. */
export const labelsOfInputs = (inputs: readonly InputValue[], space: string): Labels => {
  const isPrivate = inputs.some((i) => i.from === 'memory');
  return {
    ...{ spaces: [], private: isPrivate, untrusted: false },
    privateSources: isPrivate ? [`memory:${space}`] : [],
  };
};

/** The one question of a run, with everything that is missing in it. */
export function questionFor(task: TaskJson, missing: readonly string[]): string {
  const words = task.inputs.filter((i) => missing.includes(i.name)).map(inputWords);
  return `For ${task.title} I need ${listed(words)}.`;
}
const monthDay = (d: Day): string =>
  Temporal.PlainDate.from(d).toLocaleString('en-GB', { day: 'numeric', month: 'long' });
/** A value as the owner reads it: "12 to 19 March". */
export function shownValue(value: string): string {
  const [from, to] = value.split(' to ');
  const isDay = (x: string | undefined): x is string => x !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(x);
  if (!isDay(from)) return value;
  if (!isDay(to)) return to === undefined ? monthDay(from) : value;
  return from.slice(0, 7) === to.slice(0, 7)
    ? `${Number(from.slice(8))} to ${monthDay(to)}`
    : `${monthDay(from)} to ${monthDay(to)}`;
}
/** "Trip search · Lisbon · 12 to 19 March" (rule 20 of the lane). */
export const headOf = (title: string, inputs: readonly InputValue[]): string =>
  [title, ...inputs.map((i) => shownValue(i.value))].join(' · ');
