import { constants, existsSync, lstatSync, readdirSync, readlinkSync, realpathSync } from 'node:fs';
import { fromHost, placeOf, requireHost } from './host-folder.ts';
import { cp, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import type { JsonObject, Origin } from '@xinu/proto';
import { defineFaultPoints, faultAt } from '../../engine/fault.ts';
import type { FileRecord } from '../../engine/workspace.ts';
import { Quoted, XinuError, diskError } from '../../errors.ts';
import type { FolderHold } from '../paths/folders.ts';
import { type Resolved, isIn } from '../paths/guard.ts';
import { openReal, pathError } from '../paths/open.ts';
import { folded, isSensitive } from '../paths/sensitive.ts';
import { isFromOutside } from '../labels.ts';
import { requireGoing } from '../limits.ts';
import { bearing } from '../outcome.ts';
import type { ToolContext, ToolResult } from '../types.ts';
import { removeTree, requireNoStop } from './copy-tree.ts';
import { readWhole, sha256 } from './hash.ts';
import { type MadeFolder, makeFolders } from './kept-places.ts';
import { MAX_KEPT_AT_ONCE, type Placing, saysKept } from './kept.ts';
import { acrossVolumes, countInside, isSameEntry, moveTo, sizeInside } from './move.ts';
import type { Beside } from './own-copy.ts';
import {
  type FileParts,
  asNamed,
  facts,
  folderClosed,
  holdOf,
  isFree,
  isUnopened,
  knownAt,
  knownOf,
  nameOf,
  readable,
  requireOpen,
} from './parts.ts';
import { isBesideBuild } from './plain-document.ts';
import { quieted } from './quiet.ts';
import { replaceFile, temporaryFor } from './safe-write.ts';
import { type Starts, startsAfterMove, startsItself, startsOf, strictest } from './starts.ts';
import { digestOf, requireSame, treeDigest } from './tree.ts';

FAULT: defineFaultPoints('relocate', ['relocate_planned', 'relocate_copied']);

export interface MoveArgs {
  from: string;
  to: string;
}
export interface TrashArgs {
  paths: string[];
}

/** A sheet for a guarded file is for one act on that file. A copy of it elsewhere would be guarded by nothing. */
function unguarded(p: FileParts, input: string, ctx: ToolContext): Resolved {
  const at = readable(p, input, ctx.runId);
  if (at.zone === 'guarded')
    throw new XinuError(
      'policy_blocked',
      'Only one guarded file at a time may be read, written or edited. It cannot be moved or removed.',
    );
  return at;
}
// A rename or Trash needs both names checked against the local journal. Copies only read the source.
function journalPlace(p: FileParts, input: string, ctx: ToolContext): Resolved {
  const at = unguarded(p, input, ctx);
  if (!at.hostChoice) return at;
  if (at.zone !== 'folder_write')
    throw new XinuError('permission_missing', 'This folder is open for reading only.');
  requireHost(p.host);
  const local = p.guard.resolve(input, ctx.runId);
  if (local.folderId !== at.folderId || local.hostChoice !== at.hostChoice) throw folderClosed();
  return local;
}

/** The path of something that is to go from where it is; the folders that the owner opened stay, wherever they lie. */
function movable(p: FileParts, input: string, ctx: ToolContext): Resolved {
  const at = journalPlace(p, input, ctx);
  requireWhole(p, input, at, ctx);
  const opened = p.folders.list().filter((f) => isIn(f.path, at.real));
  if (at.inWorkspace === 'files' || at.inWorkspace === 'tmp' || opened.some((f) => f.path === at.real))
    throw new XinuError('policy_blocked', `${input} is a whole folder that stays where it is`);
  // Elsewhere it would have other rights than the owner gave it.
  if (opened.length > 0)
    throw new XinuError(
      'policy_blocked',
      `${input} holds a folder that the owner has opened by itself, which stays where it is; take the other parts one by one`,
    );
  // Else the file would go that it leads to, and the link would stay and lead nowhere.
  if (p.guard.isLink(input, ctx.runId))
    throw new XinuError('invalid_argument', `${input} is a link; move what it leads to`);
  return at;
}
/**
 * Every name that a new place has: where it is, how the call names it, and what each link on the way makes of that. They are
 * asked for anew before each step, since a link can have come there meanwhile.
 */
const namesAt = (p: FileParts, to: Resolved, input: string, ctx: ToolContext): string[] => [
  to.real,
  ...p.guard.names(input, ctx.runId),
];
/** Something is there, and nothing in it is closed to the run. */
function requireWhole(p: FileParts, input: string, at: Resolved, ctx: ToolContext): void {
  if (lstatSync(at.real, { throwIfNoEntry: false }) === undefined)
    throw new XinuError('not_found', `there is nothing at ${input}`);
  if (p.guard.holdsClosed(at.real, ctx.runId))
    throw new XinuError(
      'policy_blocked',
      `${input} holds a folder that is closed to you; take its parts one by one`,
    );
}
/**
 * What is taken into the workspace: a copy, so reading is enough, and the first one stays (R-535). Out of no opened folder
 * it is asked about, as reading it there is.
 */
function takeable(p: FileParts, input: string, ctx: ToolContext): Resolved {
  const at = unguarded(p, input, ctx);
  if (!at.hostChoice) requireWhole(p, input, at, ctx);
  return at;
}

export interface Move {
  from: Resolved;
  to: Resolved;
  /** The digest of everything in it (`tree.ts`). */
  tree: string;
  files: number;
  /** Out of a folder of the owner into the workspace: the first one stays where it is. */
  isCopy: boolean;
  /** The strictest of what its files do at their new place. */
  starts: Starts | undefined;
  /** What was kept from loading or running by itself before it goes out, and the files that nobody could look into. */
  quiet: Quiet;
}
interface Quiet {
  removed: number;
  unread: string[];
}
const AS_IT_IS: Quiet = { removed: 0, unread: [] };

export async function planMove(p: FileParts, args: MoveArgs, ctx: ToolContext): Promise<Move> {
  const found = journalPlace(p, args.to, ctx);
  const isCopy =
    found.inWorkspace !== undefined && readable(p, args.from, ctx.runId).inWorkspace === undefined;
  const from = isCopy ? takeable(p, args.from, ctx) : movable(p, args.from, ctx);
  const to = inOtherCapitals(from, found, args.to);
  if (from.hostChoice) {
    const stat = await requireHost(p.host)().call('files.stat', { place: placeOf(from) });
    if (stat.kind !== 'file') throw new XinuError('invalid_argument', 'Choose the files in this folder.');
  }
  const there = lstatSync(to.real, { throwIfNoEntry: false });
  if (there !== undefined && !isSameEntry(from.real, to.real))
    throw new XinuError(
      'conflict',
      there.isDirectory()
        ? `${args.to} is a folder; give the whole new name, as ${join(args.to, 'name')}`
        : `there is something at ${args.to} already; choose another name`,
    );
  if (to.real.startsWith(`${from.real}/`))
    throw new XinuError('invalid_argument', 'a folder cannot be moved into itself');
  if (isCopy && from.hostChoice) {
    const file = await fromHost(requireHost(p.host), placeOf(from));
    return { from, to, files: 1, isCopy, quiet: AS_IT_IS, starts: undefined, tree: file.sha256 };
  }
  const files = countInside(from.real, namesAt(p, to, args.to, ctx));
  const isDelivery = from.inWorkspace !== undefined && to.inWorkspace === undefined;
  const quiet = isDelivery ? await makeQuiet(p, from, ctx) : AS_IT_IS;
  const m = { from, to, files, isCopy, quiet, starts: undefined, tree: await treeDigest(from.real) };
  if (isCopy || to.inWorkspace !== undefined) return m;
  const starts = await startsIn(m, asNamed(args.to, to.real), isDelivery);
  // The words of a stranger, which somebody or something would run: that asks, whoever has read them (R-535).
  const isTheirs = starts === 'later' && (await isBrought(p, m, ctx));
  return { ...m, starts: isTheirs ? 'itself' : starts };
}

/**
 * On a disk that makes no difference between `Note.md` and `note.md` the second name leads to the first file. A rename to
 * it is one all the same.
 */
function inOtherCapitals(from: Resolved, to: Resolved, input: string): Resolved {
  const name = basename(input);
  const isIt = to.real === from.real && folded(name) === folded(basename(from.real));
  if (!isIt || name === basename(from.real)) return to;
  return {
    ...{ ...to, real: join(dirname(to.real), name) },
    ...(to.inWorkspace === undefined ? {} : { inWorkspace: join(dirname(to.inWorkspace), name) }),
  };
}

/** What a bot made is judged by all that is in it. A file of the owner stays what it was, unless its new name changes that. */
async function startsIn(m: Pick<Move, 'from' | 'to'>, named: string, isDelivery: boolean) {
  const found = new Set<Starts | undefined>();
  const from = m.from.real;
  for (const { real, isLink } of thingsUnder(from))
    // A folder that the owner has under a second name is both.
    for (const to of new Set([m.to.real, named])) {
      const inside = real.slice(from.length + 1);
      const path = join(to, inside);
      if (!isDelivery) found.add(startsAfterMove({ from, to, inside }));
      else found.add(isLink ? startsLinked(path) : await startsDelivered(real, path));
      if (isLink) found.add(startsBehind({ real, path, to, isDelivery }));
    }
  return strictest(found);
}
async function startsDelivered(real: string, path: string): Promise<Starts | undefined> {
  const { data, mode } = await readWhole(real);
  const isExecutable = (mode & 0o111) !== 0;
  return startsOf({ path, before: null, next: data, besideBuild: isBesideBuild(path), isExecutable });
}
/** Nobody knows what will stand behind a link of a bot when somebody runs it. */
const startsLinked = (path: string): Starts => (startsItself(path) ? 'itself' : 'later');
/** Of a link, by what it leads to from its new place. What lies in the same folder with it is judged by itself. */
function startsBehind(o: {
  real: string;
  path: string;
  to: string;
  isDelivery: boolean;
}): Starts | undefined {
  const says = readlinkSync(o.real);
  const leads = resolve(dirname(o.path), says);
  const isNew = !isIn(leads, o.to) && (o.isDelivery || leads !== resolve(dirname(o.real), says));
  return isNew && [leads, endOf(leads)].some((at) => startsItself(at)) ? 'itself' : undefined;
}

interface Thing {
  real: string;
  isLink: boolean;
}
/** The plain files and the links at or under a real path. */
const thingsUnder = (real: string): Thing[] => {
  const s = lstatSync(real);
  if (s.isDirectory()) return readdirSync(real).flatMap((name) => thingsUnder(join(real, name)));
  return s.isFile() || s.isSymbolicLink() ? [{ real, isLink: s.isSymbolicLink() }] : [];
};
/** The plain files among them, whose bytes are read. */
const filesUnder = (real: string): string[] => thingsUnder(real).flatMap((x) => (x.isLink ? [] : [x.real]));

/**
 * What a stranger had a word in goes where the owner says, and loads nothing from outside when it is opened (S1). It is
 * changed in the workspace, before anybody is asked, so that the owner signs for the bytes that they get.
 */
async function makeQuiet(p: FileParts, from: Resolved, ctx: ToolContext): Promise<Quiet> {
  const quiet: Quiet = { removed: 0, unread: [] };
  for (const real of thingsUnder(from.real).flatMap(fileBehind)) {
    const at = p.guard.zoneOf(real, ctx.runId);
    // What a link leads to outside of the workspace is not brought by this.
    if (at.inWorkspace === undefined) continue;
    const { data } = await readWhole(real);
    const old = sha256(data);
    const { labels, origin } = knownOf(p, at, old, ctx.runId);
    if (!labels.untrusted) continue;
    const next = quieted(real, data, { isOwn: origin === 'agent' });
    if (next.isUnread === true) quiet.unread.push(nameOf(at));
    if (next.removed === 0) continue;
    quiet.removed += next.removed;
    p.workspaces.note(ctx.runId, { relPath: at.inWorkspace, sha256: sha256(next.data), origin, labels });
    await replaceFile(real, next.data, { old, carry: (from, to) => p.outside.carry(from, to) });
  }
  return quiet;
}
/** The file itself, or the one that a link leads to. */
const fileBehind = ({ real, isLink }: Thing): string[] =>
  isLink ? [endOf(real)].filter((end) => lstatSync(end, { throwIfNoEntry: false })?.isFile()) : [real];
/** Where a path ends when every link in it is followed, as far as there is anything. */
function endOf(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return path === dirname(path) ? path : join(endOf(dirname(path)), basename(path));
  }
}
const thingsMoved = (m: Move): JsonObject => ({
  ...{ from: m.from.real, to: m.to.real, tree: m.tree, files: m.files },
  folderIds: folderIdsOf([m.from, m.to]),
});
/** With what was taken out before the owner was asked. Once it is done, nothing is left of that to be found again. */
export const targetOfMove = (m: Move): JsonObject => ({ ...thingsMoved(m), quieted: m.quiet.removed });
export const folderIdsOf = (all: readonly Resolved[]): string[] => [
  ...new Set(all.flatMap((r) => r.folderId ?? [])),
];

export async function makeMove(p: FileParts, args: MoveArgs, ctx: ToolContext): Promise<ToolResult> {
  const m = await planMove(p, args, ctx);
  if (!m.isCopy || !isFree(m.from)) requireAllowed(ctx, [m.from, m.to], thingsMoved(m));
  p.room();
  FAULT: await faultAt('relocate_planned');
  // Something guarded can have come into it since it was looked at, and no byte of that is read.
  if (!m.isCopy || !m.from.hostChoice) countInside(m.from.real, namesAt(p, m.to, args.to, ctx));
  // The labels stand under the new names before the files do.
  if (m.to.inWorkspace !== undefined && !m.isCopy)
    for (const real of filesUnder(m.from.real)) {
      const digest = sha256((await readWhole(real)).data);
      const known = await knownAt(p, p.guard.zoneOf(real, ctx.runId), digest, ctx.runId);
      const relPath = join(m.to.inWorkspace, real.slice(m.from.real.length));
      p.workspaces.note(ctx.runId, { relPath, sha256: digest, ...known });
    }
  const hold = holdOf(p, [m.from, m.to], ctx);
  try {
    return await carryOut(p, m, args, { ctx, hold });
  } finally {
    hold.release();
  }
}

/**
 * Asked right before it gets its new name: the way there can lead elsewhere by now, or through a name under which something
 * in it is guarded. `staged`: where a copy of it stands until then.
 */
function requirePlace(
  p: FileParts,
  m: Move,
  { args, ctx, staged }: { args: MoveArgs; ctx: ToolContext; staged?: string },
): void {
  const { real, zone, folderId } = inOtherCapitals(m.from, journalPlace(p, args.to, ctx), args.to);
  // Letter by letter: a disk that tells `Shelf` from `shelf` has two folders there.
  if (real !== m.to.real || zone !== m.to.zone || folderId !== m.to.folderId)
    throw new XinuError('conflict', `${args.to} leads elsewhere by now. Look again; nothing was moved`);
  const names = namesAt(p, m.to, args.to, ctx);
  if (staged === undefined) countInside(m.from.real, names);
  else countInside(staged, names, m.to.real);
}

async function carryOut(
  p: FileParts,
  m: Move,
  args: MoveArgs,
  { ctx, hold }: { ctx: ToolContext; hold: FolderHold },
): Promise<ToolResult> {
  requireGoing(ctx);
  let madeFolders: MadeFolder[];
  try {
    madeFolders = makeFolders(dirname(m.to.real));
  } catch (e) {
    throw pathError(e, args.to);
  }
  if (m.isCopy) return takeCopy(p, m, args, { ctx, hold });
  await noteOrigins(p, m, ctx);
  const stop = AbortSignal.any([ctx.signal, ctx.stopping, hold.signal]);
  const mayName = (): void => {
    requireOpen(hold);
    requirePlace(p, m, { args, ctx });
  };
  const act = async (beside?: Beside): Promise<void> => {
    // To say where the files come from can take a while.
    requireGoing(ctx);
    requireOpen(hold);
    if (m.from.hostChoice && m.to.hostChoice && !isSameEntry(m.from.real, m.to.real)) {
      const device = p.deviceOf ?? ((path: string) => Promise.resolve(lstatSync(path).dev));
      const [source, destination] = await Promise.all([device(m.from.real), device(dirname(m.to.real))]);
      mayName();
      if (source !== destination) await acrossVolumes(m.from.real, m.to.real, stop, mayName, beside);
      else await requireHost(p.host)().call('files.move', { from: placeOf(m.from), to: placeOf(m.to) });
    } else await moveTo(m.from.real, m.to.real, stop, mayName, beside);
  };
  try {
    const { folderId } = m.from.inWorkspace === undefined ? m.from : m.to;
    const isUndone = ![m.from, m.to].some(isUnopened);
    if (m.to.inWorkspace !== undefined || folderId === undefined || !isUndone) await act();
    else await p.kept.place({ ...placingOf(m), runId: ctx.runId, folderId, tree: m.tree, madeFolders }, act);
  } catch (e) {
    const isHere = lstatSync(m.from.real, { throwIfNoEntry: false }) !== undefined;
    const isThere = lstatSync(m.to.real, { throwIfNoEntry: false }) !== undefined;
    const isClear = e instanceof XinuError && (e.code === 'conflict' || e.code === 'outcome_unknown');
    if (isHere && isThere && !isClear)
      throw new XinuError('outcome_unknown', `${args.from} may stand at both places now; look at them`);
    throw e;
  }
  return {
    origin: 'system',
    content: facts({ from: nameOf(m.from), to: nameOf(m.to), ...saysQuiet(m, ctx) }),
    receipt: { level: 'read_back', ref: { path: m.to.real }, at: ctx.clock.now() },
  };
}

function saysQuiet({ quiet }: Move, ctx: ToolContext): JsonObject {
  const before = ctx.approved?.target['quieted'];
  const removed = quiet.removed + (typeof before === 'number' ? before : 0);
  const notes = [
    ...(removed === 0
      ? []
      : [
          'Pictures, templates or scripts that it would have loaded or run by itself when somebody opens it were cut off; links to follow stay. Tell the owner.',
        ]),
    ...(quiet.unread.length === 0
      ? []
      : [`Nobody could look into ${quiet.unread.join(', ')}, so it may load something when it is opened.`]),
  ];
  return notes.length === 0 ? {} : { ...(removed === 0 ? {} : { cutOff: removed }), note: notes.join(' ') };
}

const placingOf = (m: Move): Pick<Placing, 'kind' | 'path' | 'movedTo'> =>
  m.from.inWorkspace === undefined
    ? { kind: 'move', path: m.from.real, movedTo: m.to.real }
    : { kind: 'made', path: m.to.real };

/** The file of the owner stays where it is, and the workspace remembers whose it was before anybody cleans it. */
async function takeCopy(
  p: FileParts,
  m: Move,
  args: MoveArgs,
  { ctx, hold }: { ctx: ToolContext; hold: FolderHold },
): Promise<ToolResult> {
  const files: { path: string; sha256: string }[] = [];
  const dest = m.to.inWorkspace;
  if (dest === undefined) throw new XinuError('invalid_argument', 'A copy needs a workspace destination.');
  if (m.from.hostChoice) files.push({ path: m.from.real, sha256: m.tree });
  else for (const path of filesUnder(m.from.real)) files.push({ path, sha256: await digestOf(path) });
  p.workspaces.take(ctx.runId, files);
  // Something else can have come to stand at the new place, and only what this copy has made may go again.
  const beside = temporaryFor(m.to.real);
  try {
    requireOpen(hold);
    // A link in it could lead anywhere, and what is guarded can come into it while it is copied.
    const names = namesAt(p, m.to, args.to, ctx);
    const requireOpenName = (path: string): void => {
      if ([path, ...names.map((name) => name + path.slice(m.from.real.length))].some(isSensitive))
        throw new XinuError('policy_blocked', `${nameOf(m.from)} holds something that no bot may touch`);
    };
    if (m.from.hostChoice) {
      const file = await fromHost(requireHost(p.host), placeOf(m.from));
      if (file.sha256 !== m.tree) throw new XinuError('conflict', 'The file changed. Copy it again.');
      await writeFile(beside, file.data, { flag: 'wx' });
    } else
      await cp(m.from.real, beside, {
        ...{ recursive: true, force: false, errorOnExist: true, preserveTimestamps: true },
        ...{
          mode: constants.COPYFILE_FICLONE,
          filter: (path) => {
            requireOpenName(path);
            return !hold.signal.aborted && !lstatSync(path).isSymbolicLink();
          },
        },
      });
    // Put the provenance beside the copy before it is published. A job cannot write the workspace records.
    const records: FileRecord[] = [];
    for (const { path, sha256: digest } of files) {
      requireOpen(hold);
      const suffix = path.slice(m.from.real.length);
      const at = m.from.hostChoice ? m.from : p.guard.zoneOf(path, ctx.runId);
      const known = await knownAt(p, at, digest, ctx.runId);
      const mark = await p.outside.copyMark(path, beside + suffix);
      records.push({
        relPath: join(dest, suffix),
        sha256: digest,
        ...known,
        ...(at.folderId && mark ? { copiedMark: mark } : {}),
      });
    }
    p.workspaces.note(ctx.runId, ...records);
    FAULT: await faultAt('relocate_copied');
    // Closed meanwhile, or the way there is another one: what was copied by then goes, too.
    await moveTo(beside, m.to.real, undefined, () => {
      requireOpen(hold);
      requirePlace(p, m, { args, ctx, staged: beside });
    });
  } catch (e) {
    await removeTree(beside);
    throw diskError(e);
  }
  const links = m.from.hostChoice ? 0 : thingsUnder(m.from.real).length - files.length;
  const left = links === 0 ? '' : ` ${links} ${links === 1 ? 'link was' : 'links were'} left out.`;
  const note = `This is a copy; the original stays where it is.${left}`;
  return { origin: 'system', content: facts({ from: nameOf(m.from), to: nameOf(m.to), copied: true, note }) };
}

/** What came from outside stays that under its new name, for whoever reads it later (R-535). */
async function noteOrigins(p: FileParts, m: Move, ctx: ToolContext): Promise<void> {
  if (m.to.inWorkspace !== undefined) return;
  const { folderId = '' } = m.to;
  if (m.from.inWorkspace !== undefined) {
    // What the bot has made itself bears no mark, whatever it had read by then (R-709).
    const brought = await theirsUnder(p, m.from.real, ctx);
    const copied = new Map<string, string>();
    for (const { real, copiedMark } of brought) if (copiedMark) copied.set(real, copiedMark);
    await p.outside.mark(
      brought.flatMap(({ origin, real }) => (origin === 'untrusted' ? [real] : [])),
      copied,
    );
    return p.outside.note(
      brought.map(({ real, digest }) => ({
        path: m.to.real + real.slice(m.from.real.length),
        folderId,
        sha256: digest,
      })),
    );
  }
  const files = filesUnder(m.from.real).map((from) => ({
    ...{ from, to: `${m.to.real}${from.slice(m.from.real.length)}`, folderId },
  }));
  await p.outside.moved(files, digestOf);
}
async function isBrought(p: FileParts, m: Pick<Move, 'from' | 'to'>, ctx: ToolContext): Promise<boolean> {
  for (const end of new Set(endsOfLinks(m))) if (await isBroughtAt(p, end, ctx)) return true;
  if (m.from.inWorkspace !== undefined) return (await theirsUnder(p, m.from.real, ctx)).length > 0;
  const paths = filesUnder(m.from.real);
  const digests: string[] = [];
  for (const path of paths) digests.push(await digestOf(path));
  return p.outside.anyOf(paths, digests);
}
/** What its links lead to from their new place. What lies in it itself is not there yet, and is judged as a file. */
const endsOfLinks = (m: Pick<Move, 'from' | 'to'>): string[] =>
  thingsUnder(m.from.real)
    .filter((x) => x.isLink)
    .map(({ real }) => {
      const at = `${m.to.real}${real.slice(m.from.real.length)}`;
      return endOf(resolve(dirname(at), readlinkSync(real)));
    })
    .filter((end) => existsSync(end));
/** Whether what a link leads to came from outside, or any of it in a folder. */
async function isBroughtAt(p: FileParts, end: string, ctx: ToolContext): Promise<boolean> {
  const at = zoneBehind(p, end, ctx);
  // Nobody can say it of what is closed to the run.
  if (at === null || at.zone === 'sensitive' || at.zone === 'guarded') return true;
  if (at.inWorkspace !== undefined) return (await theirsUnder(p, end, ctx)).length > 0;
  return lstatSync(end).isDirectory() ? p.outside.anyIn({ path: end, ids: [] }) : p.outside.anyOf([end]);
}
function zoneBehind(p: FileParts, end: string, ctx: ToolContext): Resolved | null {
  try {
    return p.guard.zoneOf(end, ctx.runId);
  } catch {
    return null;
  }
}
async function theirsUnder(p: FileParts, root: string, ctx: ToolContext) {
  const found: { real: string; digest: string; origin: Origin; copiedMark: string | undefined }[] = [];
  for (const real of filesUnder(root)) {
    const digest = await digestOf(real);
    const { labels, origin, copiedMark } = knownOf(p, p.guard.zoneOf(real, ctx.runId), digest, ctx.runId);
    if (isFromOutside(labels)) found.push({ real, digest, origin, copiedMark });
  }
  return found;
}

/** An effect in a folder is the one that was allowed, down to the bytes. */
function requireAllowed(ctx: ToolContext, touched: readonly Resolved[], now: JsonObject): void {
  const allowed = ctx.approved?.target;
  if (allowed === undefined) {
    if (touched.some((r) => r.inWorkspace === undefined))
      throw new XinuError('policy_blocked', 'this was not allowed');
    return;
  }
  if (Object.entries(now).some(([k, v]) => JSON.stringify(allowed[k]) !== JSON.stringify(v)))
    throw new XinuError(
      'conflict',
      'the files are not what they were when this was allowed. Look again; nothing was changed',
    );
}

export interface Trashing {
  all: Resolved[];
  /** Everything in them, folder contents counted. */
  files: number;
  /** The digest of each. */
  trees: string[];
  /** What a copy of each takes, and whether all of them can be kept so that Undo brings them back. */
  bytes: number[];
  isKept: boolean;
  /** Whether that is because a named pipe or a socket lies in it, of which there is no copy. */
  hasPipe: boolean;
}
export async function planTrash(p: FileParts, args: TrashArgs, ctx: ToolContext): Promise<Trashing> {
  const all = [...new Map(args.paths.map((x) => [x, movable(p, x, ctx)])).values()];
  const files = all.reduce((n, r) => n + countInside(r.real), 0);
  const trees: string[] = [];
  for (const r of all) trees.push(await treeDigest(r.real));
  const sizes = all.map((r) => (r.inWorkspace === undefined ? sizeInside(r.real) : 0));
  const whole = sizes.reduce<number>((n, size) => n + (size ?? Infinity), 0);
  const isKept = !all.some(isUnopened) && whole <= MAX_KEPT_AT_ONCE && p.kept.hasRoomFor(whole);
  return { all, files, trees, isKept, hasPipe: sizes.includes(null), bytes: sizes.map((size) => size ?? 0) };
}
const thingsOf = ({ all, files, trees }: Trashing): JsonObject => ({
  ...{ paths: all.map((r) => r.real), files, trees, folderIds: folderIdsOf(all) },
});
/** With what the owner was told: whether Undo can bring it back. */
export const targetOfTrash = (t: Trashing): JsonObject => ({ ...thingsOf(t), keepsEarlier: t.isKept });

export async function makeTrash(p: FileParts, args: TrashArgs, ctx: ToolContext): Promise<ToolResult> {
  const plan = await planTrash(p, args, ctx);
  requireAllowed(ctx, plan.all, thingsOf(plan));
  if ((saysKept(ctx.approved?.target) || plan.all.some((at) => at.hostChoice)) && !plan.isKept)
    throw new XinuError(
      'conflict',
      'there is no room to keep a copy for Undo any more. Nothing was moved; try again, and the owner is asked',
    );
  FAULT: await faultAt('relocate_planned');
  const trashed: string[] = [];
  const failed: JsonObject[] = [];
  let whose: Pick<ToolResult, 'origin' | 'labels'> = { origin: 'system' };
  for (const [n, at] of plan.all.entries()) {
    // After a stop the rest stays where it is, though what is on its way into the Trash still gets there.
    if (ctx.stopping.aborted) {
      failed.push({ path: nameOf(at), why: 'the run was stopped' });
      continue;
    }
    try {
      // The path was looked at a moment ago; a link put in its place since is not followed.
      await (await openReal(at.real, 0)).close();
      // Before a copy of it is kept for Undo.
      countInside(at.real);
      const { runId, signal, stopping } = ctx;
      const hold = holdOf(p, [at], ctx);
      const stop = AbortSignal.any([signal, stopping, hold.signal]);
      const [tree = '', bytes = 0] = [plan.trees[n], plan.bytes[n]];
      const act = async (): Promise<void> => {
        // A copy for Undo can take minutes, and so can those before this one.
        countInside(at.real);
        await requireSame(at.real, tree);
        requireOpen(hold);
        requireNoStop(stop);
        if (at.hostChoice) await requireHost(p.host)().call('files.trash', { place: placeOf(at) });
        else await p.toTrash(at.real, signal);
      };
      try {
        if (at.folderId === undefined || !plan.isKept) await act();
        else {
          const { folderId } = at;
          await p.kept.place({ kind: 'trash', runId, folderId, path: at.real, tree, bytes, stop }, act);
        }
      } catch (e) {
        throw hold.signal.aborted ? folderClosed() : e;
      } finally {
        hold.release();
      }
      trashed.push(nameOf(at));
    } catch (given) {
      const e = pathError(given, nameOf(at));
      if (e instanceof Quoted) whose = bearing(e);
      failed.push({
        path: nameOf(at),
        why: e instanceof XinuError ? e.message : 'it could not be moved to the Trash',
      });
    }
  }
  const isGone = trashed.length > 0 && !plan.isKept && plan.all.some((r) => r.inWorkspace === undefined);
  const why = plan.all.some(isUnopened)
    ? 'the owner has opened no folder there for writing'
    : plan.hasPipe
      ? 'it holds a named pipe or a socket'
      : 'there was no room for it';
  const notes = [
    ...(isGone ? [`No copy is kept for Undo, because ${why}. It is in the Trash.`] : []),
    ...(failed.length === 0 ? [] : ['What failed is where it was. Nothing is ever deleted for good.']),
  ];
  const content = facts({ trashed, failed, ...(notes.length === 0 ? {} : { note: notes.join(' ') }) });
  if (trashed.length === 0) return { ...whose, content, isError: true, applied: false };
  const ref = { paths: plan.all.map((r) => r.real) };
  return { ...whose, content, receipt: { level: 'read_back', ref, at: ctx.clock.now() } };
}
