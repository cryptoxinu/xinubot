import type { Effect, JsonObject } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import type { Answer } from '../../documents/reader.ts';
import type { JSONSchema } from '../../models/types.ts';
import type { Tool, ToolContext, ToolResult } from '../types.ts';
import { readEffect, readFacts, readOnce } from './outside.ts';
import { type FileParts, facts } from './parts.ts';

/** A file on this Mac, or one of a cloud account. */
interface Given {
  source: { path?: string; account?: string; fileId?: string };
}
export const SOURCE: JSONSchema = {
  type: 'object',
  properties: {
    path: { type: 'string', minLength: 1, maxLength: 4096 },
    account: { type: 'string', minLength: 1, maxLength: 64 },
    fileId: { type: 'string', minLength: 1, maxLength: 256 },
  },
  additionalProperties: false,
  description: 'path: as in `files`, or the digest of an attachment',
};
/** For its turn, as one file is read at a time, and for the reading itself. */
const CALL_MS = 150_000;

/** What the tools for tables and for texts share: the file that a call names, and the result with its labels. */
export function documentTool(o: {
  files: () => FileParts;
  name: string;
  description: string;
  schemas: Record<string, JSONSchema>;
  summary: string;
  read(op: string, path: string, args: JsonObject, ctx: ToolContext): Promise<Answer>;
}): Tool {
  const effect = (given: unknown, ctx: ToolContext): Effect => {
    const { path } = (given as Given).source;
    return path === undefined ? 'read' : readEffect(o.files(), path, ctx.runId);
  };

  async function run(
    op: string,
    { source, ...args }: Given & JsonObject,
    ctx: ToolContext,
  ): Promise<ToolResult> {
    const { path, account, fileId } = source;
    if (path === undefined && account !== undefined && fileId !== undefined)
      return { content: [], origin: 'system', labels: NOTHING, isError: true, notYet: 'online' };
    if (path === undefined || account !== undefined || fileId !== undefined)
      throw new XinuError('invalid_argument', 'source is {path}, or {account, fileId} for a file online');
    const { known, ...got } = await o.read(op, path, args, ctx);
    if ('fault' in got) {
      const { code, message } = got.fault;
      return { ...known, isError: true, content: [{ type: 'text', text: `${code}: ${message}` }] };
    }
    const { text, ...rest } = got.answer;
    return { ...known, content: typeof text === 'string' ? facts(rest, text) : facts(got.answer) };
  }

  return {
    ...{ name: o.name, description: o.description, load: 'deferred' },
    operations: Object.fromEntries(
      Object.entries(o.schemas).map(([op, schema]) => [
        op,
        { schema, effect, labels: 'per_result', idempotent: true, timeoutMs: CALL_MS },
      ]),
    ),
    notYet: {
      online: {
        kind: 'not_built',
        what: 'Xinu Bot cannot open files of Google Drive or OneDrive yet. A copy that the owner attaches or puts into an opened folder can be read.',
        lane: 'L36c',
      },
    },
    run: (op, given, ctx) => readOnce(ctx, () => run(op, given as Given & JsonObject, ctx)),
    facts: (_, given, ctx) =>
      readFacts(o.files(), { path: (given as Given).source.path ?? '', says: 'Read this file' }, ctx),
    summary: () => o.summary,
  };
}
const NOTHING = { spaces: [], private: false, untrusted: false, privateSources: [] };
