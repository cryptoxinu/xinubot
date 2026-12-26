import type { Effect, JsonObject } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { LOCKED } from '../../documents/limits.ts';
import type { Answer } from '../../documents/reader.ts';
import type { JSONSchema } from '../../models/types.ts';
import type { Tool, ToolContext, ToolResult } from '../types.ts';
import { type FileParts, bytes, facts } from './parts.ts';
import { readEffect, readFacts, readOnce } from './reading.ts';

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
    const path = localPath(source);
    if (path === null)
      return { content: [], origin: 'system', labels: NOTHING, isError: true, notYet: 'online' };
    const { known, ...got } = await o.read(op, path, args, ctx);
    if ('fault' in got) {
      const { code, message } = got.fault;
      if (code === 'unsupported') {
        // These words name kinds of files and nothing out of this one.
        throw new XinuError(code, message, { notYet: message === LOCKED ? 'locked' : 'kind' });
      }
      return { ...known, isError: true, content: [{ type: 'text', text: `${code}: ${message}` }] };
    }
    const { path: at, answer } = got;
    const { text, ...rest } = answer;
    return {
      ...known,
      content: typeof text === 'string' ? facts({ path: at, ...rest }, text) : facts({ path: at, ...answer }),
    };
  }

  return {
    ...{ name: o.name, description: o.description, load: 'deferred' },
    operations: Object.fromEntries(
      Object.entries(o.schemas).map(([op, schema]) => [
        op,
        { schema, effect, reach: 'own', labels: 'per_result', idempotent: true, timeoutMs: CALL_MS },
      ]),
    ),
    notYet: {
      online: {
        kind: 'not_built',
        what: 'Xinu Bot cannot open files of Google Drive or OneDrive yet.',
        nearest: 'A copy that the owner attaches or puts into an opened folder can be read.',
        lane: 'L36c',
      },
      kind: {
        kind: 'not_built',
        what: 'Xinu Bot cannot read a file of this kind yet.',
        nearest: 'A copy saved as .xlsx, .csv, .docx, .pptx or .pdf can be read.',
        lane: 'L45',
      },
      locked: {
        kind: 'needs_you',
        what: 'The file is protected with a password.',
        nearest: 'A copy that the owner saves without the password can be read.',
      },
    },
    run: (op, given, ctx) => readOnce(ctx, () => run(op, given as Given & JsonObject, ctx)),
    facts(_, given, ctx) {
      const { source } = given as Given;
      const path = localPath(source);
      return path === null
        ? // No account is touched, as the answer is that this is not built.
          Promise.resolve({ ...NO_RISK, target: { file: source.fileId ?? '' }, payload: bytes('') })
        : readFacts(o.files(), { path, says: 'Read this file' }, ctx);
    },
    summary: () => o.summary,
  };
}
/** Null for a file online. */
function localPath({ path, account, fileId }: Given['source']): string | null {
  if (path !== undefined && account === undefined && fileId === undefined) return path;
  if (path === undefined && account !== undefined && fileId !== undefined) return null;
  throw new XinuError('invalid_argument', 'source is {path}, or {account, fileId} for a file online');
}
const NO_RISK = { subject: null, risks: [], account: null, machine: 'host' };
const NOTHING = { spaces: [], private: false, untrusted: false, privateSources: [] };
