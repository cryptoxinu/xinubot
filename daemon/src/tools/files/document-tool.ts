import type { Effect, JsonObject } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import type { DocumentEditor } from '../../documents/editor.ts';
import { LOCKED } from '../../documents/limits.ts';
import type { Answer } from '../../documents/reader.ts';
import type { JSONSchema } from '../../models/types.ts';
import type { Operation, Tool, ToolContext, ToolResult } from '../types.ts';
import { type WriteOperation, effectOf, writeFacts, writeOnce } from './document-writes.ts';
import { type FileParts, bytes, facts } from './parts.ts';
import { readEffect, readFacts, readOnce } from './reading.ts';

/** A file on this Mac, or one of a cloud account. */
export interface Given {
  path?: string;
  account?: string;
  fileId?: string;
}
interface OfFile {
  source: Given;
}
/** The owner's word on a file that looks signed (R-548). */
export const SIGNED: JSONSchema = {
  ...{ type: 'string', enum: ['take_out', 'blank'] },
  description: 'said by the owner: leave the signature out, or nobody has signed',
};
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
/** The work and its check are two turns, and what is written is looked at twice. */
const WRITE_MS = 330_000;

/** What the tools for tables and for texts share: the file that a call names, and the result with its labels. */
export function documentTool(o: {
  files: () => FileParts;
  name: string;
  description: string;
  schemas: Record<string, JSONSchema>;
  summary: string;
  read(op: string, path: string, args: JsonObject, ctx: ToolContext): Promise<Answer>;
  writes: Record<string, WriteOperation>;
  editor: DocumentEditor;
}): Tool {
  const writeOf = (op: string): WriteOperation | undefined =>
    Object.hasOwn(o.writes, op) ? o.writes[op] : undefined;
  const effect = (given: unknown, ctx: ToolContext): Effect => {
    const { path } = (given as OfFile).source;
    return path === undefined ? 'read' : readEffect(o.files(), path, ctx.runId);
  };

  async function run(
    op: string,
    { source, ...args }: OfFile & JsonObject,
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
    operations: Object.fromEntries([
      ...Object.entries(o.schemas).map(([op, schema]): [string, Operation] => [
        op,
        { schema, effect, reach: 'own', labels: 'per_result', idempotent: true, timeoutMs: CALL_MS },
      ]),
      ...Object.entries(o.writes).map(([op, { schema, ask }]): [string, Operation] => [
        op,
        {
          ...{ schema, reach: 'own', labels: 'per_result', timeoutMs: WRITE_MS },
          effect: (args, ctx) => effectOf(o.editor, ask(args as JsonObject), ctx),
        },
      ]),
    ]),
    notYet: {
      online: {
        kind: 'not_built',
        what: 'Xinu Bot cannot open files of Google Drive or OneDrive yet.',
        nearest: 'A copy that the owner attaches or puts into an opened folder can be read and changed.',
        lane: 'L36c',
      },
      kind: {
        kind: 'not_built',
        what: 'Xinu Bot cannot read a file of this kind yet.',
        nearest: 'A copy saved as .xlsx, .csv, .docx, .pptx or .pdf can be read.',
        lane: 'L45',
      },
      change: {
        kind: 'not_built',
        what: 'Xinu Bot cannot make this change to a file yet.',
        nearest: 'It can make a new file that holds what the changed one would say.',
        lane: 'L45',
      },
      locked: {
        kind: 'needs_you',
        what: 'The file is protected with a password.',
        nearest: 'A copy that the owner saves without the password can be read.',
      },
    },
    run(op, given, ctx) {
      const write = writeOf(op);
      if (write === undefined) return readOnce(ctx, () => run(op, given as OfFile & JsonObject, ctx));
      const ask = write.ask(given as JsonObject);
      return ask === null
        ? Promise.resolve({ content: [], origin: 'system', labels: NOTHING, isError: true, notYet: 'online' })
        : writeOnce(o.editor, ask, ctx);
    },
    lookup: (_, action) => o.editor.outcome(action.id),
    facts(op, given, ctx) {
      const write = writeOf(op);
      if (write !== undefined) {
        const ask = write.ask(given as JsonObject);
        return ask === null
          ? Promise.resolve({ ...NO_RISK, target: {}, payload: bytes('') })
          : writeFacts({ files: o.files(), editor: o.editor }, ask, ctx);
      }
      const { source } = given as OfFile;
      const path = localPath(source);
      return path === null
        ? // No account is touched, as the answer is that this is not built.
          Promise.resolve({ ...NO_RISK, target: { file: source.fileId ?? '' }, payload: bytes('') })
        : readFacts(o.files(), { path, says: 'Read this file' }, ctx);
    },
    summary: (op) => (writeOf(op) === undefined ? o.summary : (WRITING[op] ?? 'Writing a document')),
  };
}
const WRITING: Readonly<Record<string, string>> = {
  ...{ edit: 'Changing a document', undo: 'Putting back a document' },
};
/** Null for a file online. */
export function localPath({ path, account, fileId }: Given): string | null {
  if (path !== undefined && account === undefined && fileId === undefined) return path;
  if (path === undefined && account !== undefined && fileId !== undefined) return null;
  throw new XinuError('invalid_argument', 'source is {path}, or {account, fileId} for a file online');
}
const NO_RISK = { subject: null, risks: [], account: null, machine: 'host' };
const NOTHING = { spaces: [], private: false, untrusted: false, privateSources: [] };
