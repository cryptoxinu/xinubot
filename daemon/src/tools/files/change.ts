import { existsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { JsonObject, Labels } from '@xinu/proto';
import type { FileRecord } from '../../engine/workspace.ts';
import { XinuError } from '../../errors.ts';
import type { Resolved } from '../paths/guard.ts';
import { requireGoing } from '../limits.ts';
import type { ToolContext, ToolResult } from '../types.ts';
import { type Edit, applyEdits, diffOf } from './edit.ts';
import { addsOnlyGiven } from './given-addresses.ts';
import { sha256 } from './hash.ts';
import { isPage, withoutOutward } from './outward.ts';
import { saysKept } from './kept.ts';
import { type FileParts, bytes, facts, joined, nameOf, writable } from './parts.ts';
import { WITHOUT_MODES } from './local-volume.ts';
import { isBesideBuild, isPlainDocument, isTableAt } from './plain-document.ts';
import { textOf } from './read.ts';
import { present, replaceFile, requireUnchanged } from './safe-write.ts';

export interface WriteArgs {
  path: string;
  content: string;
  expectedSha256?: string;
}
export interface EditArgs {
  path: string;
  edits: Edit[];
  expectedSha256: string;
}

/** What a write or an edit would do, worked out from what stands there now. Nothing is changed by it. */
export interface Change {
  at: Resolved;
  old: string | null;
  next: Uint8Array;
  sha256: string;
  replacements?: number;
  /** Outward references that were taken out of a page (S1). */
  removed: number;
  /** What the owner reads. */
  diff: string;
  record: Pick<FileRecord, 'origin' | 'labels'>;
  /** In a folder of the owner: what stands there, and whether it is kept when this is written (L42a rule 7). */
  before: { data: Uint8Array; sha256: string } | null;
  isKept: boolean;
}

export async function planChange(
  p: FileParts,
  args: WriteArgs | EditArgs,
  ctx: ToolContext,
): Promise<Change> {
  const at = writable(p, args.path, ctx.runId);
  if (at.inWorkspace === 'files' || at.inWorkspace === 'tmp')
    throw new XinuError('invalid_argument', `${args.path} is a folder; name a file in it`);
  const now = await present(at.real);
  if ('edits' in args && now === null) throw new XinuError('not_found', `there is nothing at ${args.path}`);
  requireUnchanged(now, args.expectedSha256, args.path);
  const before = now === null ? null : textOf(now.data);
  if ('edits' in args && before === null)
    throw new XinuError('invalid_argument', `${args.path} is no text, so it cannot be edited`);
  const made = 'edits' in args ? applyEdits(before ?? '', args.edits) : { text: args.content };

  const context = p.labels(ctx.threadId);
  const was =
    now === null || at.inWorkspace === undefined ? null : p.workspaces.labelsOf(ctx.runId, at.inWorkspace);
  const labels = joined([context, ...('edits' in args && was !== null ? [was.labels] : [])]);
  // A page that a stranger had a word in could tell the outside that it was opened (S1).
  const cleaned =
    labels.untrusted && isPage(at.real, made.text)
      ? withoutOutward(made.text)
      : { text: made.text, removed: 0 };
  const next = bytes(cleaned.text);
  const isKept = await canBeKept(p, { at, now, next, labels, ctx });
  return {
    ...{ at, old: now?.sha256 ?? null, next, sha256: sha256(next), removed: cleaned.removed },
    ...('replacements' in made ? { replacements: made.replacements } : {}),
    diff:
      now !== null && before === null ? 'It replaces a file that is no text.' : diffOf(before, cleaned.text),
    ...{ before: now, isKept },
    // A stranger's file stays one, whatever part of it is edited.
    record: { labels, origin: 'edits' in args && was?.origin === 'untrusted' ? 'untrusted' : 'agent' },
  };
}

const ANY_EXECUTE = 0o111;
/** Whether this change of a file of the owner can be taken back, so that nobody has to be asked (rule 7). */
async function canBeKept(
  p: FileParts,
  c: {
    at: Resolved;
    now: { data: Uint8Array; mode: number } | null;
    next: Uint8Array;
    labels: Labels;
    ctx: ToolContext;
  },
): Promise<boolean> {
  const { at, now, next, ctx } = c;
  const { untrusted } = c.labels;
  const folder = p.folders.list(ctx.space).find((f) => f.id === at.folderId);
  if (at.zone !== 'folder_write' || folder === undefined) return false;
  const isSimple = WITHOUT_MODES.has((await p.diskOf(at.real).catch(() => null)) ?? '');
  // On such a disk tags and rules lie in a file beside it, and they cannot go along in one step.
  if (isSimple && existsSync(join(dirname(at.real), `._${basename(at.real)}`))) return false;
  const isExecutable = !isSimple && now !== null && (now.mode & ANY_EXECUTE) !== 0;
  const before = now === null ? null : { data: now.data, isExecutable };
  const besideBuild = isBesideBuild(at.real);
  if (
    !isPlainDocument({ path: at.real, before, next, untrusted, besideBuild }) ||
    !p.kept.hasRoomFor(now?.data.length ?? 0)
  )
    return false;
  if (!untrusted || !c.labels.private) return true;
  // Words of the owner can hide in an address that somebody else made the bot put together.
  const [was, is] = [now?.data, next].map((data) => new TextDecoder().decode(data));
  const isTable = isTableAt(at.real);
  return addsOnlyGiven(was ?? '', is ?? '', { given: await p.addresses(ctx.threadId), isTable });
}

export const targetOfChange = (p: FileParts, c: Change, space: string): JsonObject => {
  const folder = p.folders.list(space).find((f) => f.id === c.at.folderId);
  return {
    ...{ path: c.at.real, folderId: c.at.folderId ?? '', relPath: relativeTo(folder?.path, c.at.real) },
    ...{ oldSha256: c.old, newSha256: c.sha256, keepsEarlier: c.isKept },
  };
};
const relativeTo = (root: string | undefined, real: string): string =>
  root === undefined ? real : real.slice(root.length + 1);

export async function makeChange(
  p: FileParts,
  args: WriteArgs | EditArgs,
  ctx: ToolContext,
): Promise<ToolResult> {
  const c = await planChange(p, args, ctx);
  const allowed = ctx.approved?.target;
  if (c.at.inWorkspace === undefined && allowed === undefined)
    throw new XinuError('policy_blocked', 'this write was not allowed');
  if (
    allowed !== undefined &&
    (allowed['path'] !== c.at.real || allowed['oldSha256'] !== c.old || allowed['newSha256'] !== c.sha256)
  )
    throw new XinuError(
      'conflict',
      `${args.path} is not what it was when this was allowed. Read it again; nothing was changed`,
    );
  // It may have read a stranger's text since, or the file may have become a program.
  if (saysKept(allowed) && !c.isKept)
    throw new XinuError(
      'conflict',
      `${args.path} was allowed because it can be taken back, which does not hold for it any more. Try again; nothing was changed`,
    );
  p.room();
  if (c.at.inWorkspace !== undefined)
    p.workspaces.note(ctx.runId, { relPath: c.at.inWorkspace, sha256: c.sha256, ...c.record });
  const { real: path, folderId } = c.at;
  const own = { runId: ctx.runId, path, old: c.before, next: c.next };
  // What the owner said yes to is kept as well, for a yes can be a mistake. It is the one change that goes on without room.
  const isChanged = c.old !== c.sha256;
  const replaced = isChanged && c.at.inWorkspace === undefined ? c.before : null;
  const keeps =
    isChanged && (saysKept(allowed) || (replaced !== null && p.kept.hasRoomFor(replaced.data.length)));
  requireGoing(ctx);
  if (c.at.inWorkspace !== undefined || folderId === undefined)
    await replaceFile(path, c.next, { old: c.old, folders: true });
  else if (keeps) await p.kept.replace({ ...own, folderId });
  else await p.kept.write({ ...own, folderId });
  const notes = [
    ...(c.removed === 0
      ? []
      : [
          'Scripts and whatever the page would load from outside were taken out, because this conversation holds text of others. Put pictures and styles into the file itself.',
        ]),
    ...(replaced !== null && !keeps
      ? ['The version before is not kept, because there was no room for it.']
      : []),
  ];
  return {
    origin: 'system',
    content: facts({
      ...{ path: nameOf(c.at), sha256: c.sha256 },
      ...(c.replacements === undefined ? { created: c.old === null } : { replacements: c.replacements }),
      ...(c.removed === 0 ? {} : { removed: c.removed }),
      ...(notes.length === 0 ? {} : { note: notes.join(' ') }),
    }),
    receipt: {
      ...{ level: 'read_back', at: ctx.clock.now() },
      ref: { path: c.at.real, sha256: c.sha256 },
    },
  };
}
