import type { Effect, JsonObject } from '@xinu/proto';
import type { DocumentEditor, EditAsk } from '../../documents/editor.ts';
import type { OnlineEditAsk, OnlineEditor } from '../../documents/online/editor.ts';
import type { Answer, DocSource } from '../../documents/reader.ts';
import { type Given, sourceOf } from '../../documents/source-of.ts';
import type { JSONSchema } from '../../models/types.ts';
import type { Operation, Tool, ToolContext, ToolResult } from '../types.ts';
import { type WriteOperation, effectOf, writeFacts, writeOnce } from './document-writes.ts';
import { onlineFacts, onlineOnce } from './online-writes.ts';
import { type FileParts, bytes, facts } from './parts.ts';
import { readEffect, readFacts, readOnce } from './reading.ts';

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
    fileId: { type: 'string', minLength: 1, maxLength: 2048 },
    account: { type: 'string', minLength: 1, maxLength: 200 },
  },
  additionalProperties: false,
  description:
    'path: as in `files`, or the digest of an attachment. Or fileId: the link or id of a file at Google Drive or OneDrive, with account when several can open it',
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
  read(op: string, from: DocSource, args: JsonObject, ctx: ToolContext): Promise<Answer>;
  writes: Record<string, WriteOperation>;
  editor: DocumentEditor;
  /** For what this tool changes at a service. */
  online?: OnlineEditor;
}): Tool {
  const writeOf = (op: string): WriteOperation | undefined =>
    Object.hasOwn(o.writes, op) ? o.writes[op] : undefined;
  /** Whether a change is one of a file here or of one at a service. An edit that is taken back knows it itself. */
  const asked = (w: WriteOperation, args: unknown, ctx: ToolContext): Asked | null => {
    const ask = w.ask(args as JsonObject);
    const { online } = o;
    if (ask === null) return null;
    if (ask.op === 'online') return online === undefined ? null : { online, ask };
    if (ask.op === 'undo' && online?.has(ask.editId, ctx.threadId) === true) return { online, ask };
    return { ask };
  };
  const effect = (given: unknown, ctx: ToolContext): Effect => {
    const { path } = (given as OfFile).source;
    return path === undefined ? 'read' : readEffect(o.files(), path, ctx.runId);
  };

  async function run(
    op: string,
    { source, ...args }: OfFile & JsonObject,
    ctx: ToolContext,
  ): Promise<ToolResult> {
    const { known, ...got } = await o.read(op, sourceOf(source), args, ctx);
    if ('fault' in got) {
      const { code, message } = got.fault;
      return { ...known, isError: true, content: [{ type: 'text', text: `${code}: ${message}` }] };
    }
    const { path, online, answer } = got;
    const { text, ...rest } = answer;
    const at = online === undefined ? { path } : { name: path, ...online };
    return {
      ...known,
      content: typeof text === 'string' ? facts({ ...at, ...rest }, text) : facts({ ...at, ...answer }),
    };
  }

  return {
    ...{ name: o.name, description: o.description, load: 'deferred' },
    operations: Object.fromEntries([
      ...Object.entries(o.schemas).map(([op, schema]): [string, Operation] => [
        op,
        { schema, effect, reach: 'own', labels: 'per_result', idempotent: true, timeoutMs: CALL_MS },
      ]),
      ...Object.entries(o.writes).map(([op, write]): [string, Operation] => [
        op,
        {
          ...{ schema: write.schema, reach: 'own', labels: 'per_result', timeoutMs: WRITE_MS },
          effect: (args, ctx) => {
            const a = asked(write, args, ctx);
            if (a === null) return 'read';
            return 'online' in a ? 'external_effect' : effectOf(o.editor, a.ask, ctx);
          },
        },
      ]),
    ]),
    notYet: {
      online: {
        kind: 'not_built',
        what: 'Xinu Bot reads documents of Google Drive and OneDrive and cannot change them yet. A copy that the owner attaches or puts into an opened folder can be changed.',
        lane: 'L45c',
      },
    },
    run(op, given, ctx) {
      const write = writeOf(op);
      if (write === undefined) return readOnce(ctx, () => run(op, given as OfFile & JsonObject, ctx));
      const a = asked(write, given, ctx);
      if (a === null)
        return Promise.resolve({
          ...{ content: [], origin: 'system', labels: NOTHING, isError: true, notYet: 'online' },
        });
      return 'online' in a ? onlineOnce(a.online, a.ask, ctx) : writeOnce(o.editor, a.ask, ctx);
    },
    lookup: async (_, action) => (await o.online?.outcome(action.id)) ?? o.editor.outcome(action.id),
    facts(op, given, ctx) {
      const write = writeOf(op);
      if (write !== undefined) {
        const a = asked(write, given, ctx);
        if (a === null) return Promise.resolve({ ...NO_RISK, target: {}, payload: bytes('') });
        return 'online' in a
          ? onlineFacts(a.online, a.ask, ctx)
          : writeFacts({ files: o.files(), editor: o.editor }, a.ask, ctx);
      }
      const { source } = given as OfFile;
      const from = sourceOf(source);
      return typeof from === 'string'
        ? readFacts(o.files(), { path: from, says: 'Read this file' }, ctx)
        : Promise.resolve({ ...NO_RISK, target: { online: { ...from } }, payload: bytes('') });
    },
    summary: (op) => (writeOf(op) === undefined ? o.summary : (WRITING[op] ?? 'Writing a document')),
  };
}
type Asked = { ask: EditAsk } | { online: OnlineEditor; ask: OnlineEditAsk };
const WRITING: Readonly<Record<string, string>> = {
  ...{ edit: 'Changing a document', undo: 'Putting back a document' },
};
/** Null for a file online. */
export function localPath(given: Given): string | null {
  const from = sourceOf(given);
  return typeof from === 'string' ? from : null;
}
const NO_RISK = { subject: null, risks: [], account: null, machine: 'host' };
const NOTHING = { spaces: [], private: false, untrusted: false, privateSources: [] };
