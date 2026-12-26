import { visible } from '../../policy/odd-characters.ts';
import type { Folder } from '../paths/folders.ts';
import { isIn } from '../paths/guard.ts';
import type { MadeFolder } from './kept-places.ts';

export type State = 'kept' | 'written' | 'crossed' | 'undo' | 'undone' | 'left';
/** Why a file is not back yet, or was left as it is. */
export type Why = keyof typeof WHY;
export interface Row {
  id: number;
  runId: string;
  folderId: string;
  kind: 'change' | 'move' | 'made' | 'trash';
  path: string;
  /** Of a move. */
  movedTo: string | null;
  /** The folders that were made for it, the innermost first. */
  madeFolders: readonly MadeFolder[];
  /** Where Undo has put what stood in its place. */
  putAside: string | null;
  /** Of what went to the Trash: the size of the copy that is kept. */
  bytes: number;
  /** Of a move and of the Trash: which thing it is, as `thingAt` says it. Null: a row from before that was kept. */
  thingId: string | null;
  temporary: string | null;
  oldBlob: string | null;
  newDigest: string;
  cardId: string | null;
  state: State;
  askedAt: number | null;
  /** The last change that there was when Undo was pressed. */
  askedAfter: number | null;
  backCard: string | null;
  why: Why | null;
  createdAt: number;
}

/** How long the version before is kept (R-155), and how long at least, however much there is. */
export const KEPT_DAYS = 30;
export const LEAST_DAYS = 7;
/** So many files a notice names. */
const NAMED = 5;

const WHY = {
  edited: 'It was changed since.',
  moved: 'It was moved since.',
  taken: 'Something else is in its old place now.',
  gone: 'It is not there now.',
  no_room: 'There was no room on the disk.',
  away: 'Its folder is not there now.',
  closed: 'Its folder is not open for writing now.',
  no_access: 'macOS did not let Xinu Bot write it.',
  unlike: 'It is a link now, or has a second name somewhere else.',
  lost: 'The version before could not be read.',
  failed: 'It could not be written.',
} as const;

export interface WordParts {
  folders: readonly Folder[];
  now: number;
  zone: string;
}

/** The files by the name that the owner gave their folder. */
function nameAt(path: string, { folders }: WordParts, folderId?: string): string {
  // The innermost one, where one folder that the owner opened lies in another.
  const folder =
    folders.find((f) => f.id === folderId) ??
    folders.filter((f) => isIn(path, f.path)).sort((a, b) => b.path.length - a.path.length)[0];
  return visible(folder === undefined ? path : `${folder.label}${path.slice(folder.path.length)}`);
}
const names = (rows: readonly Row[], p: WordParts): string =>
  listed([...new Map(rows.map((r) => [r.path, nameAt(r.path, p, r.folderId)])).values()]);
const moves = (rows: readonly Row[], p: WordParts): string =>
  listed(rows.map((r) => `${nameAt(r.path, p, r.folderId)} to ${nameAt(r.movedTo ?? r.path, p)}`));
function listed(all: readonly string[]): string {
  const more = all.length - NAMED;
  return more > 0 ? `${all.slice(0, NAMED).join(', ')} and ${more} more` : all.join(', ');
}

function changes(rows: readonly Row[], p: WordParts): string {
  const crossed = rows.filter((r) => r.state === 'crossed');
  const placed = rows.filter((r) => r.state !== 'crossed');
  const moved = placed.filter((r) => r.kind === 'move');
  const trashed = placed.filter((r) => r.kind === 'trash');
  const sure = placed.filter((r) => r.kind === 'change' || r.kind === 'made');
  const made = new Set(sure.filter((r) => r.oldBlob === null).map((r) => r.path));
  const [edited, isNew] = [sure.filter((r) => !made.has(r.path)), sure.filter((r) => made.has(r.path))];
  return [
    ...(edited.length === 0 ? [] : [`Changed ${names(edited, p)}.`]),
    ...(isNew.length === 0 ? [] : [`Made ${names(isNew, p)}.`]),
    ...(moved.length === 0 ? [] : [`Moved ${moves(moved, p)}.`]),
    ...(trashed.length === 0 ? [] : [`Moved to the Trash: ${names(trashed, p)}.`]),
    ...(crossed.length === 0
      ? []
      : [`${names(crossed, p)} got another change while Xinu Bot was at it. See whether all is well there.`]),
  ].join(' ');
}

const lastRun = (rows: readonly Row[]): string | undefined => rows.at(-1)?.runId;
export const ofLastRun = (rows: readonly Row[]): Row[] => rows.filter((r) => r.runId === lastRun(rows));

/** How the sentence about Undo begins. What stands before it holds true without Undo too. */
const UNDO = { one: 'Undo puts back', last: 'Undo takes back' } as const;
const AGAIN = 'Xinu Bot tries again by itself.';

/** What a notice says after a restore of Xinu Bot, which leaves the versions before behind. */
export function withoutVersions(text: string, notice: 'changed' | 'back'): string {
  const cut =
    notice === 'back'
      ? text.lastIndexOf(` ${AGAIN}`)
      : Math.max(...Object.values(UNDO).map((begin) => text.lastIndexOf(` ${begin} `)));
  if (cut < 0) return text;
  return `${text.slice(0, cut)} Xinu Bot was put back from a backup since, and the versions before are not in it.`;
}

/** What the notice says while something can be taken back. `rows` in the order of the changes. */
export function changedText(rows: readonly Row[], p: WordParts): string {
  const last = ofLastRun(rows);
  const files = new Set(rows.map((r) => r.path)).size;
  const since = timeOf(rows[0]?.createdAt ?? p.now, p);
  return [
    ...(last.length === rows.length
      ? [changes(rows, p), `${UNDO.one} what was there before.`]
      : [
          `${files} ${files === 1 ? 'file' : 'files'} changed since ${since}. The last time: ${changes(last, p)}`,
          `${UNDO.last} the last time, "Undo all" everything since ${since}.`,
        ]),
    `This works for ${KEPT_DAYS} days, or for at least ${LEAST_DAYS} when many versions are kept.`,
  ].join(' ');
}
export const goneText = (rows: readonly Row[], p: WordParts): string =>
  `${changes(rows, p)} What was there before is not kept any more.`;

/** `9:00` today, and `24 Dec, 9:00` on any other day. */
function timeOf(at: number, { now, zone }: WordParts): string {
  const [then, today] = [at, now].map((ms) => new Date(ms).toLocaleDateString('en-GB', DAY(zone)));
  const time = new Date(at).toLocaleTimeString('en-GB', {
    ...{ timeZone: zone, hour: 'numeric', minute: '2-digit' },
  });
  return then === today ? time : `${String(then)}, ${time}`;
}
const DAY = (timeZone: string) => ({ timeZone, day: 'numeric', month: 'short' }) as const;

/** What the notice says after Undo was pressed. `rows` are those of one press. */
export function backText(rows: readonly Row[], p: WordParts): string {
  const [left, waits] = [rows.filter((r) => r.state === 'left'), rows.filter((r) => r.state === 'undo')];
  const others = new Set([...left, ...waits].map((r) => r.path));
  const undone = rows.filter((r) => r.state === 'undone' && !others.has(r.path));
  // Where it had been moved to is no place of it any more.
  const back = undone.filter((r) => !undone.some((m) => m.movedTo !== null && isIn(r.path, m.movedTo)));
  const trashed = back.filter((r) => r.kind === 'trash');
  const because = (what: string, some: readonly Row[]): string[] =>
    [...new Set(some.map((r) => r.why ?? 'failed'))].map((why) => {
      const its = some.filter((r) => (r.why ?? 'failed') === why);
      return `${what}: ${names(its, p)}. ${WHY[why]}`;
    });
  return [
    ...(back.length === 0 ? [] : [`As before: ${names(back, p)}.`]),
    // Undo puts a copy back: macOS keeps the Trash closed to a program without a right to the whole disk.
    ...(trashed.length === 0 ? [] : [`Still in the Trash as well: ${names(trashed, p)}.`]),
    ...back.flatMap((r) =>
      r.putAside === null
        ? []
        : [
            `What stood in the place of ${nameAt(r.path, p, r.folderId)} is now ${nameAt(r.putAside, p, r.folderId)}.`,
          ],
    ),
    ...because('Left as it is', left),
    ...because('Not back yet', waits),
    ...(waits.length === 0 ? [] : [AGAIN]),
  ].join(' ');
}
