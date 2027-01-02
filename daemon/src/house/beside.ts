import { type Reader, findRun } from '../engine/rows.ts';
import { readMeta, writeMeta } from '../gateway/meta.ts';
import type { Tx } from '../store/index.ts';
import { OUTSIDE } from '../tools/labels.ts';
import type { LabelStore } from '../tools/types.ts';

export type Sources = ReturnType<LabelStore['read']>['sources'];

const MARKS: ReadonlySet<string> = new Set(['untrusted', OUTSIDE]);
/**
 * Names and titles of the house are data that a card shows as such. They are no text that led a bot to anything. What was
 * seen through a camera is, and the steps of the talk say whether that was so (`hasOtherInTalk`).
 */
export const fromOutside = (sources: Sources): Sources =>
  sources.filter((s) => s.tool.split('.')[0] !== 'house');
export const isOfHouse = (sources: Sources): boolean =>
  sources.some((s) => s.label === 'untrusted') && !fromOutside(sources).some((s) => MARKS.has(s.label));

/** Only a result that brought a still carries this source. A question can carry an untrusted device name too. */
export const CAMERA_SOURCE = 'house.camera';

const page = 'a page';
const message = 'a message';
const file = 'a file';
/** What a tool brings, for the owner. */
const BRINGS: Readonly<Record<string, string>> = {
  ...{ mail: 'a mail', calendar: 'a calendar entry', notes: 'a note', contacts: 'a contact' },
  ...{ web_search: page, web_fetch: page, web_check: page, browser: page },
  ...{ slack: message, messages: message, telegram: message },
  ...{ files: file, find_file: file, doc: file, sheet: file },
};
const MOST_KINDS = 3;
/** What was read beside the message of the owner, as "a mail" or "a page". */
export function besideWords(r: Reader, runId: string, sources: Sources): string[] {
  // A source records the first untrusted step only. A camera can be a later one, after a device named itself.
  const seen = r
    .prepare(
      `SELECT 1 FROM runs o JOIN steps s ON s.run_id = o.id
       WHERE o.thread_id = (SELECT thread_id FROM runs WHERE id = ?) AND s.kind = 'tool'
       AND s.tool = 'house' AND s.operation = 'look'
       AND EXISTS (SELECT 1 FROM json_each(s.labels, '$.privateSources') WHERE value = ?) LIMIT 1`,
    )
    .get([runId, CAMERA_SOURCE]);
  const all = fromOutside(sources)
    .filter((s) => MARKS.has(s.label))
    .map((s) => BRINGS[s.tool.split(/[.:]/)[0] ?? ''] ?? 'something from outside');
  if (seen !== undefined) all.unshift('a camera');
  return [...new Set(all)].slice(0, MOST_KINDS);
}

/** A run is over long before this. */
const KEPT_MS = 7 * 24 * 60 * 60_000;
const UNNAMED = 'house_unnamed:';
const rootOf = (r: Reader, runId: string): string => findRun(r, runId)?.rootId ?? runId;
/**
 * Whether a run, or one that works for it, has laid something before the owner already that needs their signature and that
 * they did not name. There is one such card and never a second, so that a text from outside fills no screen (R-709).
 */
export const hasAskedUnnamed = (r: Reader, runId: string): boolean =>
  readMeta<boolean>(r, `${UNNAMED}${rootOf(r, runId)}`, false);
export function noteUnnamed(t: Tx, runId: string, now: number): void {
  t.prepare('DELETE FROM meta WHERE key GLOB ? AND created_at < ?').run([`${UNNAMED}*`, now - KEPT_MS]);
  writeMeta(t, `${UNNAMED}${rootOf(t, runId)}`, true, now);
}

/** One camera clarification and one signature for a plain order, even when calls come together. */
export function firstHouseQuestion(t: Tx, runId: string, now: number, kind: 'look' | 'order'): boolean {
  const key = `${UNNAMED}${kind}:${rootOf(t, runId)}` as const;
  if (readMeta<boolean>(t, key, false)) return false;
  t.prepare('DELETE FROM meta WHERE key GLOB ? AND created_at < ?').run([
    `${UNNAMED}${kind}:*`,
    now - KEPT_MS,
  ]);
  writeMeta(t, key, true, now);
  return true;
}
