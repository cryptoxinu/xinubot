import { basename, join } from 'node:path';
import { XinuError } from '../../errors.ts';
import { readWhole, sha256 } from '../files/hash.ts';
import { type FileParts, isFree, knownOf } from '../files/parts.ts';
import { textOf } from '../files/read.ts';
import type { Folder } from '../paths/folders.ts';
import type { Resolved } from '../paths/guard.ts';
import type { ToolContext } from '../types.ts';
import { type CommandReport, type ScriptStart, classify } from './classify.ts';
import { under } from './directories.ts';
import type { ShellParser } from './parse.ts';

export interface RunArgs {
  command: string;
  environment?: 'workspace' | 'container';
  cwd?: string;
  folders?: string[];
  timeoutSeconds?: number;
  reason?: string;
}
/** A file that the command starts, by the bytes that it had a moment before. */
export interface Started {
  path: string;
  sha256: string;
}
/** One that came from outside, with what stands in it. Null: it is no text. */
export interface Brought extends Started {
  bytes: number;
  text: string | null;
}
/** All that is known of a command before it runs. */
export interface JobPlan {
  command: string;
  report: CommandReport;
  cwd: string;
  mounts: Folder[];
  runs: Started[];
  /** Those of `runs` that came from outside. They run once the owner has seen what stands in them. */
  brought: Brought[];
  /** The real paths of the files from outside for which nobody is being asked. */
  strange: string[];
}

/** A script of the bot can start others; deeper than this nobody writes. */
const DEPTH = 3;

export async function planJob(
  p: FileParts,
  parse: ShellParser,
  args: RunArgs,
  ctx: ToolContext,
): Promise<JobPlan> {
  const mounts = mountsOf(p, args.folders ?? [], ctx.space);
  const cwd = cwdOf(p, args.cwd, mounts, ctx);
  const starts: ScriptStart[] = [];
  const report = classify(args.command, parse, { cwd, starts });
  if (report.class === 'refuse') throw new XinuError('invalid_argument', report.reason);
  const root = await p.workspaces.open(ctx.runId);
  const strange = p.workspaces.untrusted(ctx.runId).map((path) => join(root, path));
  const runs = new Map<string, Started>();
  const brought = new Map<string, Brought>();
  const followed = new Set<string>();
  let workspace: string[] | undefined;
  const candidates = (name: string): string[] => {
    workspace ??= [...p.workspaces.look(ctx.runId).keys()].sort();
    const file = basename(name).toLowerCase();
    return workspace.filter((s) => basename(s).toLowerCase() === file).map((s) => join(root, s));
  };

  /** Every file that this text starts, and those that a shell script among them starts in turn. */
  const follow = async (files: ScriptStart[], depth: number): Promise<void> => {
    for (const { name, cwd: here } of files) {
      const path = under(here, name);
      // When only Bash knows the folder, bind every possible file to the same approval. The sandbox keeps
      // outside candidates unreadable. A namesake elsewhere must not prevent the bot running its own file.
      for (const candidate of path === null ? candidates(name) : [path]) {
        const found = await startedFile(p, candidate, ctx.runId, mounts);
        if (found === null) continue;
        const started = { path: found.name, sha256: found.sha256 };
        runs.set(found.at.real, started);
        if (found.strange) {
          if (path === null) {
            if (!strange.includes(found.at.real)) strange.push(found.at.real);
            continue;
          }
          brought.set(found.at.real, { ...started, bytes: found.bytes, text: found.text });
        }
        const key = JSON.stringify([found.at.real, here]);
        if (depth < DEPTH && found.script !== null && !followed.has(key)) {
          followed.add(key);
          const nested: ScriptStart[] = [];
          const child = classify(found.script, parse, { cwd: here, starts: nested });
          report.opaque ||= child.opaque;
          await follow(nested, depth + 1);
        }
      }
    }
  };
  await follow(starts, 0);
  return {
    command: args.command,
    report,
    cwd,
    mounts,
    strange: strange.filter((path) => !brought.has(path)),
    brought: [...brought.values()],
    runs: [...runs.values()],
  };
}

function mountsOf(p: FileParts, ids: readonly string[], space: string): Folder[] {
  const own = p.folders.list(space);
  return [...new Set(ids)].map((id) => {
    const folder = own.find((f) => f.id === id);
    if (
      folder &&
      p.folders
        .layers(space)
        .some(
          (l) =>
            l.folder?.hostChoice &&
            (l.path === folder.path ||
              l.path.startsWith(folder.path + '/') ||
              folder.path.startsWith(l.path + '/')),
        )
    )
      throw new XinuError('permission_missing', 'Use the file tools for this folder.');
    if (folder !== undefined) return folder;
    const known = own.map((f) => `${f.id} (${f.label}, ${f.path})`).join('; ');
    throw new XinuError(
      'not_found',
      `there is no folder ${id}. ${known === '' ? 'The owner has opened no folder to you' : `These are open: ${known}`}`,
    );
  });
}

function cwdOf(p: FileParts, input: string | undefined, mounts: readonly Folder[], ctx: ToolContext): string {
  const at = p.guard.resolve(input ?? '.', ctx.runId);
  const mounted = at.folderId !== undefined && mounts.some((f) => f.id === at.folderId);
  if (at.zone === 'workspace' || mounted) return at.real;
  if (at.folderId !== undefined)
    throw new XinuError(
      'invalid_argument',
      `cwd is in the folder ${at.folderId}; name that id in \`folders\` too, so that the command can read it`,
    );
  throw new XinuError('policy_blocked', 'a command starts in the workspace or in one of its `folders`');
}

interface StartedFile {
  at: Resolved;
  name: string;
  sha256: string;
  bytes: number;
  strange: boolean;
  text: string | null;
  script: string | null;
}
/** Null for a program of the system, and for what is not there: the shell will say so. */
async function startedFile(
  p: FileParts,
  path: string,
  runId: string,
  mounts: readonly Folder[],
): Promise<StartedFile | null> {
  let at: Resolved;
  try {
    at = p.guard.resolve(path, runId);
  } catch {
    return null;
  }
  if (!isFree(at)) return null;
  // A command has no access to a folder that only the file tools can read.
  if (at.zone !== 'workspace' && (at.hostChoice || !mounts.some((f) => f.id === at.folderId))) return null;
  const file = await readWhole(at.real).catch(() => null);
  if (file === null) return null;
  const digest = sha256(file.data);
  const text = textOf(file.data);
  const isScript = /\.(?:sh|bash|zsh|command)$/.test(at.real) || /^#!.*\b(?:ba|z|k)?sh\b/.test(text ?? '');
  const { origin } = knownOf(p, at, digest, runId);
  return {
    ...{ at, name: at.inWorkspace ?? at.real, sha256: digest },
    ...{ strange: origin === 'untrusted', bytes: file.data.byteLength, text },
    script: isScript ? text : null,
  };
}
