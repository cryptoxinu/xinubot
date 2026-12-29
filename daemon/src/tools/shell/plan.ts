import { basename, isAbsolute, join, resolve } from 'node:path';
import { XinuError } from '../../errors.ts';
import { readWhole, sha256 } from '../files/hash.ts';
import { type FileParts, knownOf } from '../files/parts.ts';
import { textOf } from '../files/read.ts';
import type { Folder } from '../paths/folders.ts';
import type { Resolved } from '../paths/guard.ts';
import type { ToolContext } from '../types.ts';
import { type CommandReport, classify } from './classify.ts';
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
  /** The real paths of the files that came from outside. */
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
  const report = classify(args.command, parse);
  if (report.class === 'refuse') throw new XinuError('invalid_argument', report.reason);
  const mounts = mountsOf(p, args.folders ?? [], ctx.space);
  const cwd = cwdOf(p, args.cwd, mounts, ctx);
  const root = await p.workspaces.open(ctx.runId);
  const strange = p.workspaces.untrusted(ctx.runId).map((path) => join(root, path));
  const runs = new Map<string, Started>();
  const brought: Brought[] = [];

  /** Every file that this text starts, and those that a shell script among them starts in turn. */
  const follow = async (text: string, said: CommandReport, depth: number): Promise<void> => {
    const moves = parse(text).commands.some(({ words }) => /^(?:cd|pushd)$/.test(words[0]?.text ?? ''));
    for (const start of said.starts) {
      // After a `cd` nobody knows which folder a relative path begins at, so each one with that name counts.
      const named = moves && !isAbsolute(start) ? strange.filter((s) => basename(s) === basename(start)) : [];
      for (const path of named.length > 0 ? named : [resolve(cwd, start)]) {
        const found = await startedFile(p, path, ctx.runId);
        if (found === null || runs.has(found.at.real)) continue;
        const started = { path: found.name, sha256: found.sha256 };
        runs.set(found.at.real, started);
        if (found.strange) brought.push({ ...started, bytes: found.bytes, text: found.text });
        if (depth < DEPTH && found.script !== null)
          await follow(found.script, classify(found.script, parse), depth + 1);
      }
    }
  };
  await follow(args.command, report, 0);
  return { command: args.command, report, cwd, mounts, strange, brought, runs: [...runs.values()] };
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
async function startedFile(p: FileParts, path: string, runId: string): Promise<StartedFile | null> {
  let at: Resolved;
  try {
    at = p.guard.resolve(path, runId);
  } catch {
    return null;
  }
  if (at.zone === 'outside' || at.zone === 'sensitive') return null;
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
