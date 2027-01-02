import { lstatSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { Effect, Json, JsonObject } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import type { JSONSchema } from '../../models/types.ts';
import { type Link, type ReadStep, addressesIn } from '../../web/address-record.ts';
import type { Resolved } from '../paths/guard.ts';
import type { Tool, ToolContext, ToolResult } from '../types.ts';
import { onHost, fromHost, placeOf, requireHost } from './host-folder.ts';
import { readWhole, sha256 } from './hash.ts';
import { type FileParts, type Known, facts, isFree, labelsOutside, nameOf, ownIn, textAt } from './parts.ts';
import { type ReadArgs, isDigest, readFileTool } from './read.ts';
import { lookAt, readEffect, readFacts, readOnce } from './reading.ts';
import { MOST_ENTRIES, search, walk } from './search.ts';

interface ListArgs {
  path: string;
  depth?: number;
  limit?: number;
}
interface SearchArgs {
  path: string;
  query: string;
  in?: 'content' | 'name';
  regex?: boolean;
  glob?: string;
  limit?: number;
}
type Args = ReadArgs | ListArgs | SearchArgs;

const path: Json = { type: 'string', minLength: 1, maxLength: 4096 };
const object = (properties: Record<string, Json>, required: string[]): JSONSchema => ({
  ...{ type: 'object', properties, required, additionalProperties: false },
});
const whole = (minimum: number, maximum?: number): Json => ({
  ...{ type: 'integer', minimum },
  ...(maximum === undefined ? {} : { maximum }),
});

/** Reads the workspace and the folders of the owner; anything else on the Mac only when the owner allows it once. */
export function filesTool(p: FileParts): Tool {
  const look = (args: Args, ctx: ToolContext): Promise<Resolved> => lookAt(p, args.path, ctx);

  const mayEnter =
    (runId: string, from: Resolved) =>
    (real: string): boolean => {
      try {
        if (from.hostChoice) return p.guard.chosen?.(real, runId)?.hostChoice === from.hostChoice;
        const { zone, hostChoice } = p.guard.zoneOf(real, runId);
        if (hostChoice !== from.hostChoice) return false;
        return isFree({ real, zone }) || (zone !== 'sensitive' && zone === from.zone);
      } catch {
        return false; // a folder of the other space
      }
    };

  /** What names in a folder bring with them: the names are the owner's or a stranger's, and never ours. */
  const knownIn = async (
    at: Resolved,
    runId: string,
    read: { paths: readonly string[]; digests?: readonly string[] },
  ): Promise<Known> => {
    if (at.inWorkspace === undefined)
      return {
        origin: 'untrusted',
        labels: await ownIn(p, at, labelsOutside(at), { ...read, paths: [at.real, ...read.paths] }),
      };
    const labels = p.workspaces.labelsIn(runId);
    return { origin: labels.untrusted ? 'untrusted' : 'agent', labels };
  };

  async function list({ path: input, depth = 1, limit = 200 }: ListArgs, ctx: ToolContext) {
    const at = await look({ path: input }, ctx);
    if (!at.hostChoice) folderAt(at.real, input);
    const entries: Json[] = [];
    const seen: string[] = [];
    let truncated = false;
    const found = at.hostChoice
      ? onHost(requireHost(p.host), at.real, placeOf(at), depth, mayEnter(ctx.runId, at), () => {
          truncated = true;
        })
      : walk(at.real, {
          ...{ depth, mayEnter: mayEnter(ctx.runId, at), signal: ctx.signal },
          leftOut: (what) => (truncated ||= what === 'rest'),
        });
    for await (const e of found) {
      ctx.signal.throwIfAborted();
      if (entries.length === limit) {
        truncated = true;
        break;
      }
      const s =
        e.size !== undefined && e.modifiedAt !== undefined
          ? { mtimeMs: e.modifiedAt, size: e.size }
          : lstatSync(e.real, { throwIfNoEntry: false });
      if (s === undefined) continue;
      const modifiedAt = Math.round(s.mtimeMs);
      entries.push({ path: nameIn(at, e.path), kind: e.kind, size: s.size, modifiedAt });
      seen.push(e.real);
    }
    // The only place where a bot learns which folders it has.
    const folders =
      at.inWorkspace === 'files'
        ? p.folders.list(ctx.space).map(({ id, label, path: real, access }) => ({
            ...{ id, label, path: real, access },
          }))
        : [];
    const known = await knownIn(at, ctx.runId, { paths: seen });
    return {
      ...known,
      content: facts({
        ...{ path: nameOf(at), entries, truncated },
        ...(folders.length === 0 ? {} : { folders }),
      }),
    };
  }

  async function find(args: SearchArgs, ctx: ToolContext): Promise<ToolResult> {
    const at = await look(args, ctx);
    if (!at.hostChoice) folderAt(at.real, args.path);
    const host = at.hostChoice ? requireHost(p.host) : undefined;
    const from = new Map<string, string>();
    const byHost = host
      ? {
          entries: (cut: () => void) => onHost(host, at.real, placeOf(at), 100, mayEnter(ctx.runId, at), cut),
          read: async (real: string) => {
            const file = await fromHost(
              host,
              placeOf(p.guard.chosen?.(real, ctx.runId) ?? {}),
              5 * 1024 * 1024,
            );
            from.set(real, file.sha256);
            return file.data;
          },
        }
      : {};
    const { matches, files, skipped, skippedFolders, isCut, truncated } = await search(
      at.real,
      {
        ...{
          query: args.query,
          in: args.in ?? 'content',
          regex: args.regex === true,
          limit: args.limit ?? 50,
        },
        ...(args.glob === undefined ? {} : { glob: args.glob }),
      },
      { ...byHost, clock: ctx.clock, mayEnter: mayEnter(ctx.runId, at), signal: ctx.signal },
    );
    const named = matches.map((m) => ({ ...m, path: nameIn(at, m.path) }));
    const note = at.hostChoice
      ? 'Search part of this folder. I look inside up to 200 files at a time.'
      : `Only the first ${MOST_ENTRIES} files and folders were looked at. Search a folder inside`;
    const digests: string[] = [];
    if (at.inWorkspace === undefined)
      for (const real of files) {
        if (!at.hostChoice) digests.push(sha256((await readWhole(real)).data));
        else {
          const digest = from.get(real);
          if (!digest) throw new XinuError('conflict', 'This file changed. Search again.');
          digests.push(digest);
        }
      }
    return {
      ...(await knownIn(at, ctx.runId, { paths: matches.map((m) => join(at.real, m.path)), digests })),
      content: facts({
        ...{ matches: named, skipped, skippedFolders, truncated },
        ...(isCut ? { note } : {}),
      }),
    };
  }

  async function answered(op: string, args: Args, ctx: ToolContext): Promise<ToolResult> {
    if (op === 'list') return list(args, ctx);
    if (op === 'search') return find(args as SearchArgs, ctx);
    if (!isDigest(args.path)) await look(args, ctx);
    return readFileTool(p, args, ctx);
  }

  const effect = (args: unknown, ctx: ToolContext): Effect => readEffect(p, (args as Args).path, ctx.runId);
  const common = {
    ...{ effect, reach: 'own' as const, deletes: false },
    ...{ labels: 'per_result' as const, idempotent: true as const },
  };

  return {
    name: 'files',
    description:
      'Read or search text, images and folders. Paths default to workspace. List . for open folders.',
    load: 'always',
    operations: {
      read: { ...common, schema: object({ path, offset: whole(1), limit: whole(1, 2000) }, ['path']) },
      list: { ...common, schema: object({ path, depth: whole(1, 3), limit: whole(1, 1000) }, ['path']) },
      search: {
        ...common,
        schema: object(
          {
            ...{ path, query: { type: 'string', minLength: 1, maxLength: 500 } },
            ...{ in: { type: 'string', enum: ['content', 'name'] }, regex: { type: 'boolean' } },
            ...{ glob: { type: 'string', minLength: 1, maxLength: 200 }, limit: whole(1, 200) },
          },
          ['path', 'query'],
        ),
      },
    },
    notYet: {
      document: {
        kind: 'not_built',
        what: 'Xinu Bot cannot read this kind of document yet.',
        nearest: 'A copy saved as .docx, .xlsx, .pptx, .csv or .pdf can be read.',
        lane: 'L45',
      },
      sound: {
        kind: 'needs_you',
        what: 'The part of Xinu Bot that listens to recordings is off. The health page shows it.',
        nearest: 'Paste what is said in it as text.',
      },
      recording: {
        kind: 'not_built',
        what: 'Xinu Bot cannot open a recording or a film of this kind yet.',
        nearest: 'What is said in a copy saved as .m4a, .mp3, .wav, .mp4 or .mov can be written down.',
      },
    },
    run: (op, given, ctx) => readOnce(ctx, () => answered(op, given as Args, ctx)),
    facts(op, given, ctx) {
      const args = given as Args;
      const says = { read: 'Read this file', list: 'List this folder', search: 'Search this folder' }[op];
      const query = op === 'search' ? ` for "${(args as SearchArgs).query}"` : '';
      return readFacts(p, { path: args.path, says: `${says ?? op}${query}` }, ctx);
    },
    summary: (op) =>
      op === 'search' ? 'Searching files' : op === 'list' ? 'Looking into a folder' : 'Reading a file',
  };
}

/** The addresses in the files that were read outside the workspace, where a bot writes what it likes. */
export function fileLinks({ result }: ReadStep): Link[] {
  const [first, ...rest] = result.content.map((b) => (b.type === 'text' ? b.text : ''));
  const said = JSON.parse(first ?? '{}') as JsonObject;
  const found = (Array.isArray(said['matches']) ? said['matches'] : []) as JsonObject[];
  const isOutside = (o: JsonObject): boolean => textAt(o, 'path').startsWith('/');
  const texts = [...(isOutside(said) ? rest : []), ...found.filter(isOutside).map((m) => textAt(m, 'text'))];
  return texts.flatMap(addressesIn).map((url) => ({ url, from: 'file' }));
}

/** The name of something found under a folder, for the next call. */
function nameIn(at: Resolved, found: string): string {
  const root = nameOf(at);
  return root === '.' ? found : join(root, found);
}

function folderAt(real: string, input: string): void {
  const s = statSync(real, { throwIfNoEntry: false });
  if (s === undefined) throw new XinuError('not_found', `there is nothing at ${input}`);
  if (!s.isDirectory())
    throw new XinuError(
      'invalid_argument',
      `${input} is a file. Read it with files.read, or give its folder and the glob "${basename(real)}"`,
    );
}
