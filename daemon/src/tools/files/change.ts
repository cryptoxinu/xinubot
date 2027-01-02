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
import { type Cleaned, gainsOutward, isPage, isQuiet, withoutOutward } from './outward.ts';
import { saysKept } from './kept.ts';
import {
  type FileParts,
  asNamed,
  bytes,
  facts,
  holdOf,
  isUnopened,
  joined,
  knownOf,
  nameOf,
  readable,
  requireOpen,
} from './parts.ts';
import { WITHOUT_MODES } from './local-volume.ts';
import { isBesideBuild, isPlainDocument, isTableAt } from './plain-document.ts';
import { textOf } from './read.ts';
import { type Starts, startsOf, strictest } from './starts.ts';
import { isFromOutside } from '../labels.ts';
import { presentAt, replaceFile, requireUnchanged } from './safe-write.ts';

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
  /** Whether that was a page of a stranger. */
  isTheirs: boolean;
  /** What the owner reads. */
  diff: string;
  record: Pick<FileRecord, 'origin' | 'labels'>;
  /** In a folder of the owner: what stands there, and whether it is kept when this is written (L42a rule 7). */
  before: { data: Uint8Array; sha256: string } | null;
  isKept: boolean;
  /** Whether it is kept of a document that anybody may change unasked on day one (R-155). */
  isPlain: boolean;
  starts: Starts | undefined;
}

export async function planChange(
  p: FileParts,
  args: WriteArgs | EditArgs,
  ctx: ToolContext,
): Promise<Change> {
  const at = readable(p, args.path, ctx.runId);
  if (at.unreached !== undefined) throw at.unreached;
  if (at.inWorkspace === 'files' || at.inWorkspace === 'tmp')
    throw new XinuError('invalid_argument', `${args.path} is a folder; name a file in it`);
  const now = await presentAt(at, p.host);
  if ('edits' in args && now === null) throw new XinuError('not_found', `there is nothing at ${args.path}`);
  requireUnchanged(now, args.expectedSha256, args.path);
  const before = now === null ? null : textOf(now.data);
  if ('edits' in args && before === null)
    throw new XinuError('invalid_argument', `${args.path} is no text, so it cannot be edited`);
  const made = 'edits' in args ? applyEdits(before ?? '', args.edits) : { text: args.content };

  const context = p.labels(ctx.threadId);
  const was = now === null || at.inWorkspace === undefined ? null : knownOf(p, at, now.sha256, ctx.runId);
  const keeps = was !== null && ('edits' in args || before === made.text);
  const labels = joined([context, ...(keeps ? [was.labels] : [])]);
  const isLooked = labels.untrusted && isPage(at.real, made.text);
  // Whether what stands there is a stranger's. What runs in it is theirs, and not what the owner asked for.
  const isStrange =
    isLooked &&
    now !== null &&
    !isQuiet(before ?? '') &&
    (at.inWorkspace === undefined
      ? await p.outside.anyOf([at.real], [now.sha256])
      : was?.origin === 'untrusted');
  const isTheirs = ('edits' in args || before === made.text) && isStrange;
  const cleaned = isLooked
    ? quietPage(isStrange ? null : before, made.text, isTheirs)
    : { text: made.text, removed: 0 };
  const next = bytes(cleaned.text);
  const digest = sha256(next);
  const same = was !== null && digest === now?.sha256;
  const saved = same && !keeps ? joined([context, was.labels]) : labels;
  const kept = await keptOf(p, { at, named: asNamed(args.path, at.real), now, next, labels: saved, ctx });
  return {
    ...{ at, old: now?.sha256 ?? null, next, sha256: digest, removed: cleaned.removed, isTheirs },
    ...('replacements' in made ? { replacements: made.replacements } : {}),
    diff:
      now !== null && before === null ? 'It replaces a file that is no text.' : diffOf(before, cleaned.text),
    ...{ before: now, ...kept },
    // A stranger's file stays one, whatever part of it is edited.
    record: {
      labels: saved,
      origin: same ? was.origin : keeps && was.origin === 'untrusted' ? 'untrusted' : 'agent',
    },
  };
}

/**
 * A page that a stranger had a word in could tell the outside that it was opened (S1). What the owner asked for runs in it
 * and reaches nobody. One that gains nothing that loads or runs stays as it was, letter for letter. `before`: what stood
 * there, when it was no stranger's.
 */
const quietPage = (before: string | null, next: string, isTheirs: boolean): Cleaned =>
  before !== null && !gainsOutward(before, next)
    ? { text: next, removed: 0 }
    : withoutOutward(next, { keepsScripts: !isTheirs });

const ANY_EXECUTE = 0o111;
/** Whether this change of a file of the owner can be taken back, and what the file is (rule 7, R-535). */
async function keptOf(
  p: FileParts,
  c: {
    at: Resolved;
    named: string;
    now: { data: Uint8Array; mode: number } | null;
    next: Uint8Array;
    labels: Labels;
    ctx: ToolContext;
  },
): Promise<Pick<Change, 'isKept' | 'isPlain' | 'starts'>> {
  const { at, now, next, ctx } = c;
  const { untrusted } = c.labels;
  const folder = p.folders.list(ctx.space).find((f) => f.id === at.folderId);
  if (at.inWorkspace !== undefined) return { isKept: false, isPlain: false, starts: undefined };
  const isSimple = !at.hostChoice && WITHOUT_MODES.has((await p.diskOf(at.real).catch(() => null)) ?? '');
  // On such a disk tags and rules lie in a file beside it, and they cannot go along in one step.
  const loses = isSimple && existsSync(join(dirname(at.real), `._${basename(at.real)}`));
  const isExecutable = !isSimple && now !== null && (now.mode & ANY_EXECUTE) !== 0;
  const before = now === null ? null : { data: now.data, isExecutable };
  // An editor or an agent finds it by the name that the bot gave, too, when that leads there through a link.
  const written = [...new Set([at.real, c.named])].map((path) => ({
    ...{ path, before, next, besideBuild: isBesideBuild(path) },
  }));
  const isOpened = at.zone === 'folder_write' && folder !== undefined;
  const isKept = isOpened && !loses && p.kept.hasRoomFor(now?.data.length ?? 0);
  const starts = strictest(written.map(startsOf));
  if (!isKept || starts === 'itself' || !written.every((w) => isPlainDocument({ ...w, untrusted })))
    return { isKept, isPlain: false, starts };
  // A new file goes again with Undo, and an address in it is one that somebody has to follow.
  if (now === null || !untrusted || !c.labels.private) return { isKept, isPlain: true, starts };
  // Words of the owner can hide in an address that somebody else made the bot put together.
  const [was, is] = [now?.data, next].map((data) => new TextDecoder().decode(data));
  const isTable = isTableAt(at.real);
  const given = await p.addresses(ctx.threadId);
  const isPlain = addsOnlyGiven(was ?? '', is ?? '', { given, isTable });
  // Then it is no longer a document that is only read, for whoever has read something from outside.
  return { isKept, isPlain, starts: isPlain ? starts : (starts ?? 'later') };
}

export const targetOfChange = (p: FileParts, c: Change, space: string): JsonObject => {
  const folder = p.folders.list(space).find((f) => f.id === c.at.folderId);
  return {
    ...{ path: c.at.real, folderId: c.at.folderId ?? '', relPath: relativeTo(folder?.path, c.at.real) },
    ...{ oldSha256: c.old, newSha256: c.sha256, keepsEarlier: c.isKept, plain: c.isPlain },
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
  if ((saysKept(allowed) && !c.isKept) || (allowed?.['plain'] === true && !c.isPlain))
    throw new XinuError(
      'conflict',
      `${args.path} is not what it was when this was allowed. Try again; nothing was changed`,
    );
  p.room();
  if (c.at.inWorkspace !== undefined)
    p.workspaces.note(ctx.runId, { relPath: c.at.inWorkspace, sha256: c.sha256, ...c.record });
  const { real: path, folderId } = c.at;
  if (c.at.inWorkspace === undefined && isFromOutside(c.record.labels))
    p.outside.note([{ path, folderId: folderId ?? '', sha256: c.sha256 }]);
  // What the owner said yes to is kept as well, for a yes can be a mistake. It is the one change that goes on without room.
  const isChanged = c.old !== c.sha256;
  const replaced = isChanged && c.at.inWorkspace === undefined ? c.before : null;
  const keeps =
    isChanged &&
    !isUnopened(c.at) &&
    (saysKept(allowed) || (replaced !== null && p.kept.hasRoomFor(replaced.data.length)));
  if (c.at.hostChoice && (!c.isKept || c.next.length > 1048576 || (c.before?.data.length ?? 0) > 1048576))
    throw new XinuError('conflict', 'This change cannot be kept for Undo.');
  const hold = holdOf(p, [c.at], ctx);
  const mayGo = (): void => {
    requireGoing(ctx);
    requireOpen(hold);
  };
  const own = { runId: ctx.runId, path, old: c.before, next: c.next, mayGo };
  try {
    mayGo();
    if (c.at.inWorkspace !== undefined)
      await replaceFile(path, c.next, {
        old: c.old,
        folders: true,
        carry: (from, to) => p.outside.carry(from, to),
      });
    else if ((keeps || c.at.hostChoice) && folderId !== undefined) await p.kept.replace({ ...own, folderId });
    else await p.kept.write({ ...own, folderId: folderId ?? '' });
  } finally {
    hold.release();
  }
  const notes = [
    ...(c.removed === 0
      ? []
      : [
          c.isTheirs
            ? 'What this page of somebody else runs or loads by itself was taken out.'
            : 'What the page would load from outside was taken out, because this conversation holds text of others. Scripts in the file itself stay and run. Put pictures, styles and libraries into the file.',
        ]),
    ...(replaced !== null && !keeps
      ? [
          `The version before is not kept, because ${isUnopened(c.at) ? 'the owner has opened no folder there for writing' : 'there was no room for it'}.`,
        ]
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
