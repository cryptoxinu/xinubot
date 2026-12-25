import { lstatSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { Effect, Json, JsonObject } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import type { JSONSchema } from '../../models/types.ts';
import { type Link, type ReadStep, addressesIn } from '../../web/address-record.ts';
import { pathError } from '../paths/open.ts';
import type { Resolved } from '../paths/guard.ts';
import type { ActionFacts, Tool, ToolContext, ToolResult } from '../types.ts';
import { placeAttachments } from './attachments.ts';
import { readWhole, sha256 } from './hash.ts';
import {
  type FileParts,
  type Known,
  bytes,
  facts,
  isFree,
  labelsOutside,
  nameOf,
  ownIn,
  readable,
  textAt,
} from './parts.ts';
import { type ReadArgs, isDigest, readFileTool } from './read.ts';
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
  /** What a call may look at. For a path in no folder it must be the one that the owner was asked about. */
  async function look(args: Args, ctx: ToolContext): Promise<Resolved> {
    await placeAttachments(p, ctx);
    const at = readable(p, args.path, ctx.runId);
    if (!isFree(at) && ctx.approved?.target['path'] !== at.real)
      throw new XinuError('policy_blocked', `${args.path} is in no folder that the owner has opened`);
    return at;
  }

  const mayEnter =
    (runId: string, from: Resolved) =>
    (real: string): boolean => {
      try {
        const { zone } = p.guard.zoneOf(real, runId);
        return zone !== 'sensitive' && (zone !== 'outside' || from.zone === 'outside');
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
    folderAt(at.real, input);
    const entries: Json[] = [];
    const seen: string[] = [];
    let truncated = false;
    for await (const e of walk(at.real, {
      ...{ depth, mayEnter: mayEnter(ctx.runId, at), signal: ctx.signal },
      leftOut: (what) => (truncated ||= what === 'rest'),
    })) {
      if (entries.length === limit) {
        truncated = true;
        break;
      }
      const s = lstatSync(e.real, { throwIfNoEntry: false });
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
    folderAt(at.real, args.path);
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
      { clock: ctx.clock, mayEnter: mayEnter(ctx.runId, at), signal: ctx.signal },
    );
    const named = matches.map((m) => ({ ...m, path: nameIn(at, m.path) }));
    const note = `Only the first ${MOST_ENTRIES} files and folders were looked at. Search a folder inside`;
    const digests: string[] = [];
    if (at.inWorkspace === undefined)
      for (const real of files) digests.push(sha256((await readWhole(real)).data));
    return {
      ...(await knownIn(at, ctx.runId, { paths: matches.map((m) => join(at.real, m.path)), digests })),
      content: facts({
        ...{ matches: named, skipped, skippedFolders, truncated },
        ...(isCut ? { note } : {}),
      }),
    };
  }

  /** A read that failed has changed nothing, also one that the owner had to allow. */
  async function answered(op: string, args: Args, ctx: ToolContext): Promise<ToolResult> {
    if (op === 'list') return list(args, ctx);
    if (op === 'search') return find(args as SearchArgs, ctx);
    if (!isDigest(args.path)) await look(args, ctx);
    return readFileTool(p, args, ctx);
  }

  const effect = (args: unknown, ctx: ToolContext): Effect => {
    const { path: input } = args as Args;
    if (isDigest(input)) return 'read';
    try {
      return isFree(p.guard.resolve(input, ctx.runId)) ? 'read' : 'external_effect';
    } catch {
      return 'external_effect'; // the facts say what is wrong with it, and nobody is asked
    }
  };
  const common = { effect, reach: 'own' as const, labels: 'per_result' as const, idempotent: true as const };

  return {
    name: 'files',
    description:
      'Read texts by lines, pictures and folders, and search them. Paths are absolute or relative to your workspace; `list` of `.` also names the folders opened to you.',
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
        what: 'Xinu Bot cannot read PDF and office files yet. The owner can paste the part that matters.',
        lane: 'L45',
      },
      sound: { kind: 'not_built', what: 'Xinu Bot cannot listen to sound or watch film yet.' },
    },
    async run(op, given, ctx) {
      const args = given as Args;
      if (ctx.key === undefined) return answered(op, args, ctx);
      const done = await answered(op, args, ctx).catch((e: unknown): ToolResult => {
        const text = e instanceof XinuError ? `${e.code}: ${e.message}` : 'tool_failed: it could not be read';
        return { content: [{ type: 'text', text }], origin: 'system', isError: true, applied: false };
      });
      if (done.isError === true || done.notYet !== undefined) return { ...done, applied: false };
      const ref = { path: textAt(ctx.approved?.target ?? {}, 'path') };
      return { ...done, receipt: { level: 'read_back', ref, at: ctx.clock.now() } };
    },
    async facts(op, given, ctx): Promise<ActionFacts> {
      const args = given as Args;
      const none = { subject: null, risks: [], account: null, machine: 'host' };
      if (isDigest(args.path)) return { ...none, target: { file: args.path }, payload: bytes('') };
      await placeAttachments(p, ctx);
      const at = readable(p, args.path, ctx.runId);
      try {
        statSync(at.real);
      } catch (e) {
        throw pathError(e, args.path);
      }
      const says = { read: 'Read this file', list: 'List this folder', search: 'Search this folder' }[op];
      const query = op === 'search' ? ` for "${(args as SearchArgs).query}"` : '';
      return {
        ...{ ...none, target: { path: at.real }, payload: bytes(`${says ?? op}${query}: ${at.real}`) },
        // A grant can name a folder that the owner chose and nothing else on the Mac.
        subject: null,
      };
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
