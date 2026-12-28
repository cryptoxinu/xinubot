import { isAbsolute, normalize } from 'node:path';
import type { Json, JsonObject, Labels } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import type { Workspace } from '../../engine/workspace.ts';
import type { KnownFile } from '../../store/file-records.ts';
import type { Store } from '../../store/index.ts';
import { unionLabels } from '../../store/tx.ts';
import { NONE } from '../labels.ts';
import { bearing } from '../outcome.ts';
import type { FolderHold, Folders } from '../paths/folders.ts';
import type { PathGuard, Resolved } from '../paths/guard.ts';
import type { ActionFacts, ToolContext, ToolResult } from '../types.ts';
import type { KeptFiles } from './kept.ts';
import type { DiskOf } from './local-volume.ts';
import type { OutsideFiles } from './outside.ts';
import type { PlaceOf } from './place.ts';
import type { ToTrash } from './trash.ts';

/** What the file tools, the cards and the shell share. */
export interface FileParts {
  guard: PathGuard;
  folders: Folders;
  workspaces: Workspace;
  store: () => Store;
  /** The labels of everything that the thread has read. */
  labels: (threadId: string) => Labels;
  /** The addresses that the owner wrote or a tool has read in the thread. */
  addresses: (threadId: string) => Promise<ReadonlySet<string>>;
  /** Throws `disk_low` when nothing may be written now. */
  room: () => void;
  toTrash: ToTrash;
  kept: KeptFiles;
  diskOf: DiskOf;
  /** Whether a service or other people have what lies there. */
  placeOf: PlaceOf;
  outside: OutsideFiles;
}
/** The run that a call belongs to. */
export type InRun = Pick<ToolContext, 'runId' | 'threadId'>;

export const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

/** A text in the target of an action, which code of ours wrote. */
export const textAt = (target: JsonObject, key: string): string => {
  const v = target[key];
  return typeof v === 'string' ? v : '';
};

/** A result as one line of facts, with a long text below it as it is and not inside quotes. */
export const facts = (value: Json, text?: string): ToolResult['content'] => [
  { type: 'text', text: JSON.stringify(value) },
  ...(text === undefined ? [] : [{ type: 'text' as const, text }]),
];

/** What a call states that shows something to the owner: words for a reader, whatever paths or addresses they name. */
export const wordsOnly = (args: unknown): ActionFacts => ({
  ...{ subject: null, risks: [], target: {}, account: null, machine: 'host' },
  payload: bytes(JSON.stringify({ text: JSON.stringify(args) })),
});

/** The name of a path that the model can use again: from the run's `files/`, or the whole of it. */
export function nameOf({ real, inWorkspace }: Resolved): string {
  return inWorkspace === undefined ? real : nameInWorkspace(inWorkspace);
}
/** The same for a path from the root of the workspace, as `Workspace.place` gives it. */
export function nameInWorkspace(inWorkspace: string): string {
  if (inWorkspace === 'files') return '.';
  return inWorkspace.startsWith('files/') ? inWorkspace.slice('files/'.length) : `../${inWorkspace}`;
}

/**
 * The path as it was named, where that leads through a link: an editor finds a file by the name of its own folder,
 * whatever stands behind that.
 */
export const asNamed = (input: string, real: string): string =>
  isAbsolute(input) ? normalize(input).replace(/(.)\/+$/, '$1') : real;

export type Known = KnownFile;

/** The labels of whatever comes out of a folder of the owner, or from anywhere else on the Mac (rule 6). */
export const labelsOutside = (at: Pick<Resolved, 'folderId'>): Labels => ({
  ...NONE,
  private: true,
  untrusted: true,
  privateSources: [at.folderId === undefined ? 'host-files' : `folder:${at.folderId}`],
});

/**
 * Where the bytes with this digest come from, and what they bring into the thread that reads them (rules 6 and 7). A file
 * on the Mac is what it is: that the owner has sent the same bytes once says nothing of who put them there (R-583).
 */
export function knownOf(p: FileParts, at: Resolved, digest: string, runId: string): Known {
  if (at.inWorkspace === undefined) return { origin: 'untrusted', labels: labelsOutside(at) };
  const { sha256, origin, labels } = p.workspaces.labelsOf(runId, at.inWorkspace);
  // It was changed between the two looks, so nothing is known of what was read.
  if (sha256 === digest) return { origin, labels };
  return { origin: 'untrusted', labels: { ...labelsOutside({}), privateSources: ['unknown-file'] } };
}

/** The same, and whether it is text from outside as far as acts on the owner's own files go (R-535). */
export async function knownAt(p: FileParts, at: Resolved, digest: string, runId: string): Promise<Known> {
  const known = knownOf(p, at, digest, runId);
  return { ...known, labels: await ownIn(p, at, known.labels, { paths: [at.real], digests: [digest] }) };
}
/** Says of what was read in a folder that the owner opened that it is the owner's own, unless any of it came from outside. */
export async function ownIn(
  p: FileParts,
  at: Pick<Resolved, 'folderId'>,
  labels: Labels,
  read: { paths: readonly string[]; digests?: readonly string[] },
): Promise<Labels> {
  if (at.folderId === undefined || !labels.untrusted) return labels;
  return (await p.outside.anyOf(read.paths, read.digests)) ? labels : { ...labels, ownFiles: true };
}

export const joined = (all: readonly Labels[]): Labels => all.reduce(unionLabels, NONE);

/** The path of something that may be read, or why it may not. `outside` and `guarded` still need the owner's word. */
export function readable(p: FileParts, input: string, runId: string): Resolved {
  const at = p.guard.resolve(input, runId);
  if (at.zone === 'sensitive')
    throw new XinuError(
      'policy_blocked',
      `${input} holds Xinu Bot itself together, such as its keys and its log, and no bot may touch it. The owner changes that in the app`,
    );
  return at;
}
/** The same for one file that is written in its place: one that is guarded as well, for the sheet decides on it. */
export function changeable(p: FileParts, input: string, runId: string): Resolved {
  const at = readable(p, input, runId);
  return at.zone === 'guarded' ? at : writable(p, input, runId);
}

/** The path of something that may be written, or why it may not (rule 2). */
export function writable(p: FileParts, input: string, runId: string): Resolved {
  const at = readable(p, input, runId);
  if (at.zone === 'guarded')
    throw new XinuError(
      'policy_blocked',
      `${input} is on the list of what is guarded, such as keys, passwords and browser data. Only one file at a time is read, written or edited there, when the owner asks for it`,
    );
  if (at.zone === 'outside')
    throw new XinuError(
      'policy_blocked',
      `${input} is outside the workspace. Write to a relative path, or ask the owner to add its folder for writing in the settings`,
    );
  if (at.zone === 'folder_read')
    throw new XinuError(
      'policy_blocked',
      `the owner has opened this folder for reading only: ${input}. Write to a relative path instead`,
    );
  return at;
}

/** Whether nobody has to be asked before this is read. */
export const isFree = ({ zone }: Resolved): boolean =>
  zone === 'workspace' || zone === 'folder_read' || zone === 'folder_write';

/** Says of an effect outside that was allowed, and that failed before it changed anything, that nothing was done. */
export async function provably<T extends ToolResult>(
  ctx: Pick<ToolContext, 'key'>,
  fn: () => Promise<T>,
): Promise<ToolResult> {
  try {
    return await fn();
  } catch (e) {
    if (ctx.key === undefined || !(e instanceof XinuError) || e.code === 'outcome_unknown') throw e;
    const text = `${e.code}: ${e.message}`;
    return { content: [{ type: 'text', text }], ...bearing(e), isError: true, applied: false };
  }
}

/**
 * For one step with things of the owner. It throws when a folder of theirs is not as open any more as when it was looked
 * at. Its signal ends when one is closed meanwhile.
 */
export function holdOf(p: FileParts, all: readonly Resolved[], ctx: ToolContext): FolderHold {
  const theirs = all.filter((at) => at.folderId !== undefined);
  try {
    const isSame = (at: Resolved): boolean => {
      const now = p.guard.zoneOf(at.real, ctx.runId);
      return now.zone === at.zone && now.folderId === at.folderId;
    };
    if (theirs.every(isSame))
      return p.folders.hold(ctx.space, [...new Set(theirs.flatMap((at) => at.folderId ?? []))]);
  } catch {
    // It is closed, whatever the words for it are.
  }
  throw folderClosed();
}
export const folderClosed = (): XinuError =>
  new XinuError('not_found', 'the folder is not open to you any more, so this was not done');
/** Asked right before a step. */
export function requireOpen({ signal }: FolderHold): void {
  if (signal.aborted) throw folderClosed();
}
