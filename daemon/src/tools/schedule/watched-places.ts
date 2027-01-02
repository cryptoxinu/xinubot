import { relative } from 'node:path';
import { XinuError } from '../../errors.ts';
import type { Trigger } from '../../scheduler/automation.ts';
import { forRead } from '../paths/guard.ts';
import type { ScheduleParts } from './index.ts';

/** A place in a folder of the owner has a number there, which no bot knows: it gives the path, as to every other tool. */
export function inFolders(
  files: ReturnType<ScheduleParts['openFiles']>,
  t: Trigger,
  ctx: { runId: string; space: string },
): Trigger {
  const placed = <T extends { path: { folderId: string; relPath: string } }>(x: T): T => {
    const path: unknown = x.path;
    if (typeof path !== 'string') return x;
    if (files === null) throw new XinuError('unsupported', 'the tools for files are off');
    const { real, folderId } = forRead(files.guard, path, ctx.runId);
    const folder = files.folders.list(ctx.space).find((f) => f.id === folderId);
    if (folder === undefined)
      throw new XinuError(
        'invalid_argument',
        'only a place in a folder that the owner has opened is watched',
        {
          field: 'trigger.path',
        },
      );
    return { ...x, path: { folderId: folder.id, relPath: relative(folder.path, real) } };
  };
  if (t.kind === 'file') return placed(t);
  if (t.kind === 'event_source' && t.source.type === 'file') return { ...t, source: placed(t.source) };
  return t.kind === 'group' ? { ...t, any: t.any.map((x) => inFolders(files, x, ctx)) } : t;
}
