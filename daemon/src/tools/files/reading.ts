import { statSync } from 'node:fs';
import type { Effect } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import type { Resolved } from '../paths/guard.ts';
import { pathError } from '../paths/open.ts';
import { bearing } from '../outcome.ts';
import type { ActionFacts, ToolContext, ToolResult } from '../types.ts';
import { placeAttachments } from './attachments.ts';
import { type FileParts, type InRun, bytes, isFree, readable, textAt } from './parts.ts';
import { isDigest } from './read.ts';

/** A read is free in the workspace and in the folders of the owner; anywhere else the owner is asked about it once. */
export function readEffect(p: FileParts, path: string, runId: string): Effect {
  if (isDigest(path)) return 'read';
  try {
    return isFree(p.guard.chosen?.(path, runId) ?? p.guard.resolve(path, runId)) ? 'read' : 'external_effect';
  } catch {
    return 'external_effect'; // the facts say what is wrong with it, and nobody is asked
  }
}

/** What a call may look at. For a path in no folder it must be the one that the owner was asked about. */
export async function lookAt(
  p: FileParts,
  path: string,
  ctx: InRun & Pick<ToolContext, 'approved'>,
): Promise<Resolved> {
  await p.folders.refresh?.();
  await placeAttachments(p, ctx);
  const at = p.guard.chosen?.(path, ctx.runId) ?? readable(p, path, ctx.runId);
  if (!isFree(at) && ctx.approved?.target['path'] !== at.real)
    throw new XinuError('policy_blocked', `${path} is in no folder that the owner has opened`);
  return at;
}

/** What the owner is asked about. `says`: the words before the path. */
export async function readFacts(
  p: FileParts,
  { path, says }: { path: string; says: string },
  ctx: ToolContext,
): Promise<ActionFacts> {
  const none = { subject: null, risks: [], account: null, machine: 'host' };
  if (isDigest(path)) return { ...none, target: { file: path }, payload: bytes('') };
  await p.folders.refresh?.();
  await placeAttachments(p, ctx);
  const at = p.guard.chosen?.(path, ctx.runId) ?? readable(p, path, ctx.runId);
  try {
    if (at.hostChoice && p.host)
      await p.host().call('files.stat', { place: { folderId: at.hostChoice, relPath: at.relPath ?? '' } });
    else statSync(at.real);
  } catch (e) {
    throw pathError(e, path);
  }
  // Without a subject: a grant can name a folder that the owner chose and nothing else on the Mac.
  return { ...none, target: { path: at.real }, payload: bytes(`${says}: ${at.real}`) };
}

/** A read that failed has changed nothing, also one that the owner had to allow. */
export async function readOnce(ctx: ToolContext, read: () => Promise<ToolResult>): Promise<ToolResult> {
  if (ctx.key === undefined) return read();
  const done = await read().catch((e: unknown): ToolResult => {
    const text = e instanceof XinuError ? `${e.code}: ${e.message}` : 'tool_failed: it could not be read';
    const whose = e instanceof XinuError ? bearing(e) : ({ origin: 'system' } as const);
    return { content: [{ type: 'text', text }], ...whose, isError: true, applied: false };
  });
  if (done.isError === true || done.notYet !== undefined) return { ...done, applied: false };
  const ref = { path: textAt(ctx.approved?.target ?? {}, 'path') };
  return { ...done, receipt: { level: 'read_back', ref, at: ctx.clock.now() } };
}
