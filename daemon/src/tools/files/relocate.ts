import { lstatSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { JsonObject } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import type { Resolved } from '../paths/guard.ts';
import { openReal, pathError } from '../paths/open.ts';
import { requireGoing } from '../limits.ts';
import type { ToolContext, ToolResult } from '../types.ts';
import { readWhole, sha256 } from './hash.ts';
import { countInside, moveTo } from './move.ts';
import { isOffice, isPage, officeLoads, withoutOutward } from './outward.ts';
import { type FileParts, facts, knownOf, nameOf, writable } from './parts.ts';
import { textOf } from './read.ts';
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
  const isRoot =
    at.inWorkspace === 'files' ||
    at.inWorkspace === 'tmp' ||
    p.folders.list().some((f) => f.path === at.real);
  if (isRoot) throw new XinuError('policy_blocked', `${input} is a whole folder that stays where it is`);
  if (lstatSync(at.real, { throwIfNoEntry: false }) === undefined)
    throw new XinuError('not_found', `there is nothing at ${input}`);
  if (p.guard.holdsClosed(at.real, ctx.runId))
    throw new XinuError(
      'policy_blocked',
      `${input} holds a folder that is closed to you; take its parts one by one`,
    );
  return at;
}

export interface Move {
  from: Resolved;
  to: Resolved;
  /** The digest of everything in it (`tree.ts`). */
  tree: string;
  files: number;
}

export async function planMove(p: FileParts, args: MoveArgs, ctx: ToolContext): Promise<Move> {
  const from = movable(p, args.from, ctx);
  const to = writable(p, args.to, ctx.runId);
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
  if (from.inWorkspace !== undefined && to.inWorkspace === undefined) await requireQuiet(p, from, ctx);
  return { from, to, files, tree: await treeDigest(from.real) };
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
  requireAllowed(ctx, [m.from, m.to], targetOfMove(m));
  p.room();
  // The labels stand under the new names before the files do.
  if (m.to.inWorkspace !== undefined)
    for (const real of filesUnder(m.from.real)) {
      const digest = sha256((await readWhole(real)).data);
      const known = knownOf(p, p.guard.zoneOf(real, ctx.runId), digest, ctx.runId);
      const relPath = join(m.to.inWorkspace, real.slice(m.from.real.length));
      p.workspaces.note(ctx.runId, { relPath, sha256: digest, ...known });
    }
  requireGoing(ctx);
  try {
    mkdirSync(dirname(m.to.real), { recursive: true, mode: 0o700 });
  } catch (e) {
    throw pathError(e, args.to);
  }
  try {
    await moveTo(m.from.real, m.to.real);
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
}
export async function planTrash(p: FileParts, args: TrashArgs, ctx: ToolContext): Promise<Trashing> {
  const all = [...new Map(args.paths.map((x) => [x, movable(p, x, ctx)])).values()];
  const files = all.reduce((n, r) => n + countInside(r.real), 0);
  const trees: string[] = [];
  for (const r of all) trees.push(await treeDigest(r.real));
  return { all, files, trees };
}
export const targetOfTrash = ({ all, files, trees }: Trashing): JsonObject => ({
  ...{ paths: all.map((r) => r.real), files, trees, folderIds: folderIdsOf(all) },
});

export async function makeTrash(p: FileParts, args: TrashArgs, ctx: ToolContext): Promise<ToolResult> {
  const plan = await planTrash(p, args, ctx);
  requireAllowed(ctx, plan.all, targetOfTrash(plan));
  const [trashed, failed]: [string[], string[]] = [[], []];
  for (const at of plan.all) {
    // After a stop the rest stays where it is, though what is on its way into the Trash still gets there.
    if (ctx.stopping.aborted) {
      failed.push(nameOf(at));
      continue;
    }
    try {
      // The path was looked at a moment ago; a link put in its place since is not followed.
      await (await openReal(at.real, 0)).close();
      await p.toTrash(at.real, ctx.signal);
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
