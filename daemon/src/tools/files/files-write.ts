import { lstatSync } from 'node:fs';
import type { Effect, Json, JsonObject, Subject } from '@xinu/proto';
import type { Action } from '../../engine/types.ts';
import { XinuError } from '../../errors.ts';
import type { JSONSchema } from '../../models/types.ts';
import type { ActionFacts, Operation, Tool, ToolContext, ToolResult } from '../types.ts';
import { placeAttachments } from './attachments.ts';
import { type EditArgs, type WriteArgs, makeChange, planChange, targetOfChange } from './change.ts';
import { readWhole, sha256 } from './hash.ts';
import { type Pairs, movePairs, moves, planPairs } from './move-pairs.ts';
import { type FileParts, bytes, provably, textAt } from './parts.ts';
import {
  type MoveArgs,
  type TrashArgs,
  folderIdsOf,
  makeMove,
  makeTrash,
  planMove,
  planTrash,
  targetOfMove,
  targetOfTrash,
} from './relocate.ts';
import { treeDigest } from './tree.ts';

/** Above so many files, folder contents counted, the owner signs each time (contracts, section 11). */
/** Above so many at once the owner is asked (contracts, section 11). */
export const BULK = 20;
const MAX_CONTENT = 1_000_000;

const path: Json = { type: 'string', minLength: 1, maxLength: 4096 };
const digest: Json = { type: 'string', pattern: '^[0-9a-f]{64}$' };
const text = (minLength: number): Json => ({ type: 'string', minLength, maxLength: MAX_CONTENT });
const object = (properties: Record<string, Json>, required: string[]): JSONSchema => ({
  ...{ type: 'object', properties, required, additionalProperties: false },
});

const SCHEMAS: Record<string, JSONSchema> = {
  write: object({ path, content: text(0), expectedSha256: digest }, ['path', 'content']),
  edit: object(
    {
      path,
      edits: {
        ...{ type: 'array', minItems: 1, maxItems: 50 },
        items: object({ find: text(1), replace: text(0), all: { type: 'boolean' } }, ['find', 'replace']),
      },
      expectedSha256: digest,
    },
    ['path', 'edits', 'expectedSha256'],
  ),
  move: object(
    {
      from: path,
      to: path,
      pairs: {
        type: 'array',
        minItems: 1,
        maxItems: 100,
        items: object({ from: path, to: path }, ['from', 'to']),
      },
    },
    [],
  ),
  trash: object({ paths: { type: 'array', items: path, minItems: 1, maxItems: 100 } }, ['paths']),
};

/** The paths that a call names. */
const pathsIn = (args: unknown): string[] => {
  const a = args as Partial<WriteArgs & MoveArgs & TrashArgs & Pairs>;
  if (a.pairs !== undefined) return a.pairs.flatMap((pair) => [pair.from, pair.to]);
  return [a.path, a.from, a.to, ...(a.paths ?? [])].filter((x) => x !== undefined);
};
/** A grant names one folder, so what touches two of them is asked about each time. */
export function folderSubjects(target: JsonObject): Subject[] {
  const many = target['folderIds'];
  const ids = Array.isArray(many) ? many : [target['folderId'] ?? ''];
  const [folderId] = ids;
  return ids.length === 1 && typeof folderId === 'string' && folderId !== ''
    ? [{ kind: 'folder', folderId }]
    : [];
}

/** The files outside the workspace that a target names, each by its real path. A target is what the owner signs. */
export function touchedBy(target: JsonObject): string[] {
  const { path: one, from, to, paths } = target;
  return [one, from, to, ...(Array.isArray(paths) ? paths : [])].filter((x) => typeof x === 'string');
}

/** Changes files in the workspace freely, and in a folder of the owner when it is allowed (rules 10 to 13). */
export function filesWriteTool(p: FileParts): Tool {
  const effect = (args: unknown, ctx: ToolContext): Effect => {
    try {
      // Into the workspace goes a copy, which changes nothing where it comes from.
      const { to } = args as Partial<MoveArgs>;
      if (to !== undefined && p.guard.resolve(to, ctx.runId).zone === 'workspace') return 'internal_write';
      return pathsIn(args).every((x) => p.guard.resolve(x, ctx.runId).zone === 'workspace')
        ? 'internal_write'
        : 'external_effect';
    } catch {
      return 'external_effect'; // the facts say what is wrong with it, and nobody is asked
    }
  };

  async function stated(op: string, args: unknown, ctx: ToolContext): Promise<ActionFacts> {
    const common = { risks: [], account: null, machine: 'host' };
    // A folder that the owner opened is the owner's own, unless its reader finds that others have it.
    const own = effect(args, ctx) === 'external_effect' ? { reach: 'own' as const } : {};
    if (op === 'move') {
      const move = moves(args);
      if ('pairs' in move) {
        const batch = await planPairs(p, move, ctx);
        return {
          ...common,
          ...own,
          ...aimed(batch.target),
          payload: bytes(batch.says),
          keepsEarlier: true,
          ...(batch.plain ? { plain: true } : { trashes: move.pairs.length }),
          ...(batch.starts === undefined ? {} : { starts: batch.starts }),
        };
      }
      const m = await planMove(p, move, ctx);
      const says = `Move ${m.from.real}\nto ${m.to.real}${m.files > 1 ? `\n(${m.files} files and folders)` : ''}`;
      return {
        ...{ ...common, ...own, ...aimed(targetOfMove(m)), payload: bytes(says), keepsEarlier: true },
        // Out of a folder of the owner, a large one counts as one to the Trash does (R-535).
        ...(m.from.inWorkspace === undefined ? { trashes: m.files } : {}),
        ...(m.starts === undefined ? {} : { starts: m.starts }),
      };
    }
    if (op === 'trash') {
      const t = await planTrash(p, args as TrashArgs, ctx);
      const isOutside = folderIdsOf(t.all).length > 0;
      return {
        ...{ ...common, ...own, ...aimed(targetOfTrash(t)), ...(isOutside ? { trashes: t.files } : {}) },
        ...(t.isKept ? { keepsEarlier: true } : {}),
        ...(isOutside && t.files > BULK ? { risks: ['bulk_trash' as const] } : {}),
        payload: bytes(
          `Move to the Trash, ${t.files} files and folders in all:\n${t.all.map((r) => r.real).join('\n')}`,
        ),
      };
    }
    const c = await planChange(p, args as WriteArgs | EditArgs, ctx);
    return {
      ...{ ...common, ...own, ...aimed(targetOfChange(p, c, ctx.space)), payload: bytes(c.diff) },
      ...(c.isKept ? { keepsEarlier: true } : {}),
      ...(c.isPlain ? { plain: true } : {}),
      ...(c.starts === undefined ? {} : { starts: c.starts }),
    };
  }

  const operations = Object.fromEntries(
    Object.entries(SCHEMAS).map(([op, schema]): [string, Operation] => [
      op,
      { schema, effect, reach: 'own', labels: { readsPrivate: false, returnsUntrusted: false } },
    ]),
  );

  return {
    name: 'files_write',
    description:
      'Edit workspace or open folders. Read for sha256 first. Move from/to or pairs of files. Moving into your workspace copies.',
    load: 'always',
    operations,
    async run(op, args, ctx): Promise<ToolResult> {
      await p.folders.refresh?.();
      await placeAttachments(p, ctx);
      return provably(ctx, () => {
        if (op === 'move') {
          const move = moves(args);
          return 'pairs' in move ? movePairs(p, move, ctx) : makeMove(p, move, ctx);
        }
        return op === 'trash'
          ? makeTrash(p, args as TrashArgs, ctx)
          : makeChange(p, args as WriteArgs | EditArgs, ctx);
      });
    },
    async facts(op, args, ctx) {
      await p.folders.refresh?.();
      await placeAttachments(p, ctx);
      return stated(op, args, ctx);
    },
    about: 'your files',
    lookup(op, action) {
      // It is asked first of all after a crash, so the owner reads of the change no later than of the end of the run.
      void p.kept.resume();
      return outcome(op, action.target);
    },
    summary: (op) =>
      ({ write: 'Writing a file', move: 'Moving a file', trash: 'Moving files to the Trash' })[op] ??
      'Changing a file',
  };
}

const aimed = (target: JsonObject): Pick<ActionFacts, 'target' | 'subject'> => ({
  target,
  subject: folderSubjects(target)[0] ?? null,
});

const isThere = (real: string): boolean => lstatSync(real, { throwIfNoEntry: false }) !== undefined;
async function digestAt(real: string): Promise<string | null> {
  return isThere(real) ? sha256((await readWhole(real)).data) : null;
}

/** After a crash: the files themselves say whether the change was made (rule 12). */
async function outcome(op: string, target: Action['target']): Promise<'applied' | 'not_applied' | 'unknown'> {
  const t: JsonObject = target;
  try {
    if (op === 'move') {
      if (Array.isArray(t['pairs'])) {
        const results = new Set<string>();
        for (const pair of t['pairs']) results.add(await outcome(op, pair as JsonObject));
        if (results.size === 1 && results.has('applied')) return 'applied';
        if (results.size === 1 && results.has('not_applied')) return 'not_applied';
        return 'unknown';
      }
      const [from, to] = [textAt(t, 'from'), textAt(t, 'to')];
      if (!isThere(to)) return isThere(from) ? 'not_applied' : 'unknown';
      // Anybody could have put something there.
      return !isThere(from) && (await treeDigest(to)) === t['tree'] ? 'applied' : 'unknown';
    }
    if (op === 'trash') {
      // One that is gone may be in the Trash, or the owner deleted it.
      return (t['paths'] as string[]).every(isThere) ? 'not_applied' : 'unknown';
    }
    const now = await digestAt(textAt(t, 'path'));
    if (now === t['newSha256']) return 'applied';
    return now === t['oldSha256'] ? 'not_applied' : 'unknown';
  } catch (e) {
    if (e instanceof XinuError) return 'unknown';
    throw e;
  }
}
