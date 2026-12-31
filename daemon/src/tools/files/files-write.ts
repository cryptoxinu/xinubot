import { forRead } from '../paths/guard.ts';
import { lstatSync } from 'node:fs';
import type { Effect, Json, JsonObject, Subject } from '@xinu/proto';
import type { Action } from '../../engine/types.ts';
import { XinuError } from '../../errors.ts';
import type { JSONSchema } from '../../models/types.ts';
import { isTrash } from '../../policy/trash.ts';
import type { ActionFacts, Operation, Tool, ToolContext, ToolResult } from '../types.ts';
import { placeAttachments } from './attachments.ts';
import {
  type Change,
  type EditArgs,
  type WriteArgs,
  makeChange,
  planChange,
  targetOfChange,
} from './change.ts';
import { ofGuarded } from './guarded.ts';
import { presentAt } from './safe-write.ts';
import { type Pairs, movePairs, moves, planPairs, recoverMoves, moveOutcome } from './move-pairs.ts';
import {
  type FileParts,
  asNamed,
  bytes,
  isFree,
  isUnopened,
  pathsOf,
  provably,
  readable,
  textAt,
} from './parts.ts';
import { lossIn } from './loss.ts';
import { textOf } from './read.ts';
import { startsItself } from './starts.ts';
import {
  type MoveArgs,
  type TrashArgs,
  makeMove,
  makeTrash,
  planMove,
  planTrash,
  targetOfMove,
  targetOfTrash,
} from './relocate.ts';

/** Above so many files, folder contents counted, the owner signs each time (contracts, section 11). */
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
  move: {
    ...object(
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
    // The local validator checks completeness. Only moves() can compare the two spellings.
    anyOf: [{ required: ['from', 'to'] }, { required: ['pairs'] }],
  },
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

/** What a write leaves of a file of the owner. In the workspace nothing is theirs. */
function lossOf({ at, before, next }: Change): boolean | undefined {
  if (before === null || at.inWorkspace !== undefined) return false;
  const was = textOf(before.data);
  return was === null ? true : lossIn(was, new TextDecoder().decode(next));
}

/** Changes files in the workspace freely, and in a folder of the owner when it is allowed (rules 10 to 13). */
export function filesWriteTool(p: FileParts): Tool {
  const effect = (args: unknown, ctx: ToolContext): Effect => {
    try {
      // Into the workspace goes a copy, which changes nothing where it comes from.
      const { from, to } = args as Partial<MoveArgs>;
      if (to !== undefined && forRead(p.guard, to, ctx.runId).zone === 'workspace')
        return isFree(forRead(p.guard, from ?? to, ctx.runId)) ? 'internal_write' : 'external_effect';
      return pathsIn(args).every((x) => forRead(p.guard, x, ctx.runId).zone === 'workspace')
        ? 'internal_write'
        : 'external_effect';
    } catch {
      return 'external_effect'; // the facts say what is wrong with it, and nobody is asked
    }
  };

  async function stated(op: string, args: unknown, ctx: ToolContext): Promise<ActionFacts> {
    // A folder that the owner opened is the owner's own, unless its reader finds that others have it.
    const own = effect(args, ctx) === 'external_effect' ? { reach: 'own' as const } : {};
    if (op === 'move') {
      const move = moves(args);
      if ('pairs' in move) {
        const batch = await planPairs(p, move, ctx);
        return {
          ...COMMON,
          ...own,
          ...aimed(batch.target),
          payload: bytes(batch.says),
          paths: batch.judged,
          deletes: batch.deletes,
          keepsEarlier: true,
          ...(batch.plain ? { plain: true } : { trashes: move.pairs.length }),
          ...(batch.starts === undefined ? {} : { starts: batch.starts }),
        };
      }
      const m = await planMove(p, move, ctx);
      const says = `Move ${m.from.real}\nto ${m.to.real}${m.files > 1 ? `\n(${m.files} files and folders)` : ''}`;
      return {
        ...{ ...COMMON, ...own, ...aimed(targetOfMove(m)), payload: bytes(says) },
        paths: pathsOf([m.from, m.to]),
        ...([m.from, m.to].some(isUnopened) ? EACH_TIME : { keepsEarlier: true }),
        // Out of a folder of the owner, a large one counts as one to the Trash does (R-535).
        ...(m.from.inWorkspace === undefined && !m.isCopy ? { trashes: m.files } : {}),
        ...(m.starts === undefined ? {} : { starts: m.starts }),
        // What is put into a Trash is deleted to its owner, whatever this is called.
        deletes: m.to.inWorkspace === undefined && isTrash(m.to.real),
      };
    }
    if (op === 'trash') {
      const t = await planTrash(p, args as TrashArgs, ctx);
      const isOutside = t.all.some((at) => at.inWorkspace === undefined);
      return {
        ...{ ...COMMON, ...own, ...aimed(targetOfTrash(t)), ...(isOutside ? { trashes: t.files } : {}) },
        ...{ paths: pathsOf(t.all), ...(t.isKept ? { keepsEarlier: true } : {}) },
        ...(t.all.some(isUnopened) ? EACH_TIME : {}),
        deletes: isOutside,
        ...(isOutside && t.files > BULK ? { risks: ['bulk_trash' as const] } : {}),
        payload: bytes(
          `Move to the Trash, ${t.files} files and folders in all:\n${t.all.map((r) => r.real).join('\n')}`,
        ),
      };
    }
    const change = args as WriteArgs | EditArgs;
    const at = readable(p, change.path, ctx.runId);
    if (at.zone !== 'guarded') return changed(change, own, ctx);
    const isStarting = [at.real, asNamed(change.path, at.real)].some((x) => startsItself(x));
    return ofGuarded(
      at,
      {
        ...{ path: change.path, text: saidOf(change), sheet: saidOf(change), isWritten: true },
        facts: {
          ...{ ...COMMON, ...own, ...EACH_TIME, subject: null },
          ...(isStarting ? { starts: 'itself' as const } : {}),
        },
      },
      () => changed(change, own, ctx),
    );
  }

  async function changed(
    args: WriteArgs | EditArgs,
    own: Pick<ActionFacts, 'reach'>,
    ctx: ToolContext,
  ): Promise<ActionFacts> {
    const c = await planChange(p, args, ctx);
    const deletes = lossOf(c);
    return {
      ...{ ...COMMON, ...own, ...aimed(targetOfChange(p, c, ctx.space)), payload: bytes(c.diff) },
      paths: pathsOf([c.at]),
      ...(c.isKept ? { keepsEarlier: true } : {}),
      ...(deletes === undefined ? {} : { deletes }),
      ...(c.isPlain ? { plain: true } : {}),
      ...(isUnopened(c.at) ? EACH_TIME : {}),
      ...(c.starts === undefined ? {} : { starts: c.starts }),
    };
  }

  const operations = Object.fromEntries(
    Object.entries(SCHEMAS).map(([op, schema]): [string, Operation] => [
      op,
      {
        ...{ schema, effect, reach: 'own', deletes: 'by_call' },
        labels: { readsPrivate: false, returnsUntrusted: false },
      },
    ]),
  );

  return {
    name: 'files_write',
    description:
      'Edit workspace or open folders. Read for sha256. Move from/to or pairs. Moves into workspace make copies.',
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
      if (op === 'move' && Array.isArray(action.target['pairs']))
        return recoverMoves(p, action, action.target['pairs'] as JsonObject[]);
      void p.kept.resume();
      return outcome(p, op, action);
    },
    summary: (op) =>
      ({ write: 'Writing a file', move: 'Moving a file', trash: 'Moving files to the Trash' })[op] ??
      'Changing a file',
  };
}

const COMMON: Pick<ActionFacts, 'risks' | 'account' | 'machine'> = {
  risks: [],
  account: null,
  machine: 'host',
};
/** What a call would change, in its own words: nothing here has seen the file. */
const saidOf = (args: WriteArgs | EditArgs): string =>
  'edits' in args
    ? args.edits.map((x) => `Take out:\n${x.find}\nPut in its place:\n${x.replace}`).join('\n\n')
    : `Write this as the whole file:\n${args.content}`;
/** The owner has opened no folder around it, so only their word for this one act lets it stand there. */
const EACH_TIME = { asksEachTime: true as const };

const aimed = (target: JsonObject): Pick<ActionFacts, 'target' | 'subject'> => ({
  target,
  subject: folderSubjects(target)[0] ?? null,
});

const isThere = (real: string): boolean => lstatSync(real, { throwIfNoEntry: false }) !== undefined;
async function outcome(
  p: FileParts,
  op: string,
  { target, runId }: Action,
): Promise<'applied' | 'not_applied' | 'unknown'> {
  const t: JsonObject = target;
  try {
    if (op === 'move') return moveOutcome(t);
    if (op === 'trash') {
      // One that is gone may be in the Trash, or the owner deleted it.
      return (t['paths'] as string[]).every(isThere) ? 'not_applied' : 'unknown';
    }
    const at = forRead(p.guard, textAt(t, 'path'), runId);
    if (
      at.zone === 'sensitive' ||
      (typeof t['folderId'] === 'string' && t['folderId'] !== (at.folderId ?? ''))
    )
      return 'unknown';
    const now = (await presentAt(at, p.host))?.sha256 ?? null;
    if (now === t['newSha256']) return 'applied';
    return now === t['oldSha256'] ? 'not_applied' : 'unknown';
  } catch (e) {
    if (e instanceof XinuError) return 'unknown';
    throw e;
  }
}
