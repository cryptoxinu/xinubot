import { lstatSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { JsonObject } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import type { Resolved } from '../paths/guard.ts';
import { openReal, pathError } from '../paths/open.ts';
import { isFromOutside } from '../labels.ts';
import { requireGoing } from '../limits.ts';
import type { ToolContext, ToolResult } from '../types.ts';
import { readWhole, sha256 } from './hash.ts';
import { type MadeFolder, copyTree, makeFolders } from './kept-places.ts';
import { MAX_KEPT_AT_ONCE, type Placing } from './kept.ts';
import { countInside, moveTo, sizeInside } from './move.ts';
import { isOffice, isPage, officeLoads, withoutOutward } from './outward.ts';
import { type FileParts, facts, isFree, knownAt, knownOf, nameOf, readable, writable } from './parts.ts';
import { isBesideBuild } from './plain-document.ts';
import { textOf } from './read.ts';
import { type Starts, startsAfterMove, startsOf } from './starts.ts';
import { treeDigest } from './tree.ts';

export interface MoveArgs {
  from: string;
  to: string;
}
export interface TrashArgs {
  paths: string[];
}

/** The path of something that is to go from where it is; the folders themselves stay. */
function movable(p: FileParts, input: string, ctx: ToolContext): Resolved {
  const at = writable(p, input, ctx.runId);
  requireWhole(p, input, at, ctx);
  const isRoot =
    at.inWorkspace === 'files' ||
    at.inWorkspace === 'tmp' ||
    p.folders.list().some((f) => f.path === at.real);
  if (isRoot) throw new XinuError('policy_blocked', `${input} is a whole folder that stays where it is`);
  return at;
}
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
/** What is taken into the workspace: a copy, so reading is enough, and the first one stays (R-535). */
function takeable(p: FileParts, input: string, ctx: ToolContext): Resolved {
  const at = readable(p, input, ctx.runId);
  if (!isFree(at))
    throw new XinuError('policy_blocked', `${input} is in no folder that the owner has opened to you`);
  requireWhole(p, input, at, ctx);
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
}

export async function planMove(p: FileParts, args: MoveArgs, ctx: ToolContext): Promise<Move> {
  const to = writable(p, args.to, ctx.runId);
  const isCopy =
    to.inWorkspace !== undefined && p.guard.resolve(args.from, ctx.runId).inWorkspace === undefined;
  const from = isCopy ? takeable(p, args.from, ctx) : movable(p, args.from, ctx);
  const there = lstatSync(to.real, { throwIfNoEntry: false });
  if (there !== undefined)
    throw new XinuError(
      'conflict',
      there.isDirectory()
        ? `${args.to} is a folder; give the whole new name, as ${join(args.to, 'name')}`
        : `there is something at ${args.to} already; choose another name`,
    );
  if (to.real.startsWith(`${from.real}/`))
    throw new XinuError('invalid_argument', 'a folder cannot be moved into itself');
  const files = countInside(from.real);
  const isDelivery = from.inWorkspace !== undefined && to.inWorkspace === undefined;
  if (isDelivery) await requireQuiet(p, from, ctx);
  const starts = isCopy || to.inWorkspace !== undefined ? undefined : await startsIn(from, to, isDelivery);
  return { from, to, files, isCopy, starts, tree: await treeDigest(from.real) };
}

/** What a bot made is judged by all that is in it. A file of the owner stays what it was, unless its new name changes that. */
async function startsIn(from: Resolved, to: Resolved, isDelivery: boolean): Promise<Starts | undefined> {
  const found = new Set<Starts | undefined>();
  for (const real of filesUnder(from.real)) {
    const path = `${to.real}${real.slice(from.real.length)}`;
    if (!isDelivery) found.add(startsAfterMove(real, path));
    else {
      const { data, mode } = await readWhole(real);
      const besideBuild = isBesideBuild(path);
      found.add(
        startsOf({ path, before: null, next: data, besideBuild, isExecutable: (mode & 0o111) !== 0 }),
      );
    }
  }
  return found.has('itself') ? 'itself' : found.has('later') ? 'later' : undefined;
}

/** The plain files at or under a real path. */
const filesUnder = (real: string): string[] =>
  lstatSync(real).isDirectory()
    ? readdirSync(real).flatMap((name) => filesUnder(join(real, name)))
    : lstatSync(real).isFile()
      ? [real]
      : [];

/** What a stranger had a word in leaves the workspace only when it loads nothing from outside (S1). */
async function requireQuiet(p: FileParts, from: Resolved, ctx: ToolContext): Promise<void> {
  for (const real of filesUnder(from.real)) {
    const { data } = await readWhole(real);
    const at = p.guard.zoneOf(real, ctx.runId);
    if (!knownOf(p, at, sha256(data), ctx.runId).labels.untrusted) continue;
    refuseLoads(nameOf(at), data);
  }
}
export function refuseLoads(name: string, data: Buffer): void {
  const text = textOf(data);
  if (isOffice(name) && officeLoads(data))
    throw new XinuError(
      'policy_blocked',
      `${name} would load something from outside when it is opened. Make it again without linked pictures or templates`,
    );
  if (text !== null && isPage(name, text) && withoutOutward(text).removed > 0)
    throw new XinuError(
      'policy_blocked',
      `${name} holds scripts or would load something from outside. Write it again with files_write, which takes that out`,
    );
}

export const targetOfMove = (m: Move): JsonObject => ({
  ...{ from: m.from.real, to: m.to.real, tree: m.tree, files: m.files },
  folderIds: folderIdsOf([m.from, m.to]),
});
export const folderIdsOf = (all: readonly Resolved[]): string[] => [
  ...new Set(all.flatMap((r) => r.folderId ?? [])),
];

export async function makeMove(p: FileParts, args: MoveArgs, ctx: ToolContext): Promise<ToolResult> {
  const m = await planMove(p, args, ctx);
  if (!m.isCopy) requireAllowed(ctx, [m.from, m.to], targetOfMove(m));
  p.room();
  // The labels stand under the new names before the files do.
  if (m.to.inWorkspace !== undefined)
    for (const real of filesUnder(m.from.real)) {
      const digest = sha256((await readWhole(real)).data);
      const known = await knownAt(p, p.guard.zoneOf(real, ctx.runId), digest, ctx.runId);
      const relPath = join(m.to.inWorkspace, real.slice(m.from.real.length));
      p.workspaces.note(ctx.runId, { relPath, sha256: digest, ...known });
    }
  requireGoing(ctx);
  let madeFolders: MadeFolder[];
  try {
    madeFolders = makeFolders(dirname(m.to.real));
  } catch (e) {
    throw pathError(e, args.to);
  }
  if (m.isCopy) return takeCopy(p, m, ctx);
  await noteOrigins(p, m, ctx);
  const act = (): Promise<void> => moveTo(m.from.real, m.to.real);
  try {
    const { folderId } = m.from.inWorkspace === undefined ? m.from : m.to;
    if (m.to.inWorkspace !== undefined || folderId === undefined) await act();
    else await p.kept.place({ ...placingOf(m), runId: ctx.runId, folderId, tree: m.tree, madeFolders }, act);
  } catch (e) {
    const isHere = lstatSync(m.from.real, { throwIfNoEntry: false }) !== undefined;
    const isThere = lstatSync(m.to.real, { throwIfNoEntry: false }) !== undefined;
    if (isHere && isThere && !(e instanceof XinuError && e.code === 'conflict'))
      throw new XinuError('outcome_unknown', `${args.from} may stand at both places now; look at them`);
    throw e;
  }
  return {
    origin: 'system',
    content: facts({ from: nameOf(m.from), to: nameOf(m.to) }),
    receipt: { level: 'read_back', ref: { path: m.to.real }, at: ctx.clock.now() },
  };
}

const placingOf = (m: Move): Pick<Placing, 'kind' | 'path' | 'movedTo'> =>
  m.from.inWorkspace === undefined
    ? { kind: 'move', path: m.from.real, movedTo: m.to.real }
    : { kind: 'made', path: m.to.real };

/** The file of the owner stays where it is, and the workspace remembers whose it was before anybody cleans it. */
async function takeCopy(p: FileParts, m: Move, ctx: ToolContext): Promise<ToolResult> {
  const taken = filesUnder(m.from.real);
  const files: { path: string; sha256: string }[] = [];
  for (const path of taken) files.push({ path, sha256: sha256((await readWhole(path)).data) });
  p.workspaces.take(ctx.runId, files);
  // A link in it could lead anywhere.
  await copyTree(m.from.real, m.to.real, { filter: (path) => !lstatSync(path).isSymbolicLink() });
  const note = 'This is a copy; the original stays where it is.';
  return { origin: 'system', content: facts({ from: nameOf(m.from), to: nameOf(m.to), copied: true, note }) };
}

/** What came from outside stays that under its new name, for whoever reads it later (R-535). */
async function noteOrigins(p: FileParts, m: Move, ctx: ToolContext): Promise<void> {
  const { folderId } = m.to;
  if (folderId === undefined) return;
  const files = filesUnder(m.from.real).map((from) => ({
    ...{ from, to: `${m.to.real}${from.slice(m.from.real.length)}`, folderId },
  }));
  if (m.from.inWorkspace === undefined) return p.outside.moved(files);
  const found: { path: string; folderId: string; sha256: string }[] = [];
  for (const { from, to } of files) {
    const digest = sha256((await readWhole(from)).data);
    const { labels } = knownOf(p, p.guard.zoneOf(from, ctx.runId), digest, ctx.runId);
    if (isFromOutside(labels)) found.push({ path: to, folderId, sha256: digest });
  }
  p.outside.note(found);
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
}
export async function planTrash(p: FileParts, args: TrashArgs, ctx: ToolContext): Promise<Trashing> {
  const all = [...new Map(args.paths.map((x) => [x, movable(p, x, ctx)])).values()];
  const files = all.reduce((n, r) => n + countInside(r.real), 0);
  const trees: string[] = [];
  for (const r of all) trees.push(await treeDigest(r.real));
  const sizes = all.map((r) => (r.inWorkspace === undefined ? sizeInside(r.real) : 0));
  const whole = sizes.reduce<number>((n, size) => n + (size ?? Infinity), 0);
  const isKept = whole <= MAX_KEPT_AT_ONCE && p.kept.hasRoomFor(whole);
  return { all, files, trees, isKept, bytes: sizes.map((size) => size ?? 0) };
}
export const targetOfTrash = ({ all, files, trees }: Trashing): JsonObject => ({
  ...{ paths: all.map((r) => r.real), files, trees, folderIds: folderIdsOf(all) },
});

export async function makeTrash(p: FileParts, args: TrashArgs, ctx: ToolContext): Promise<ToolResult> {
  const plan = await planTrash(p, args, ctx);
  requireAllowed(ctx, plan.all, targetOfTrash(plan));
  const [trashed, failed]: [string[], string[]] = [[], []];
  for (const [n, at] of plan.all.entries()) {
    // After a stop the rest stays where it is, though what is on its way into the Trash still gets there.
    if (ctx.stopping.aborted) {
      failed.push(nameOf(at));
      continue;
    }
    try {
      // The path was looked at a moment ago; a link put in its place since is not followed.
      await (await openReal(at.real, 0)).close();
      const act = (): Promise<void> => p.toTrash(at.real, ctx.signal);
      if (at.folderId === undefined || !plan.isKept) await act();
      else {
        const [tree = '', bytes = 0] = [plan.trees[n], plan.bytes[n]];
        const { folderId } = at;
        await p.kept.place({ kind: 'trash', runId: ctx.runId, folderId, path: at.real, tree, bytes }, act);
      }
      trashed.push(nameOf(at));
    } catch {
      failed.push(nameOf(at));
    }
  }
  const content = facts({
    ...{ trashed, failed },
    ...(failed.length === 0
      ? {}
      : { note: 'What failed is where it was. Nothing is ever deleted for good.' }),
  });
  if (trashed.length === 0) return { origin: 'system', content, isError: true, applied: false };
  const ref = { paths: plan.all.map((r) => r.real) };
  return { origin: 'system', content, receipt: { level: 'read_back', ref, at: ctx.clock.now() } };
}
