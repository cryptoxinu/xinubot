import type { Effect, JsonObject } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import type { DocumentEditor, EditAsk } from '../../documents/editor.ts';
import { LOCKED } from '../../documents/limits.ts';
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
/** The owner's order to sign for them (R-710). */
export const SIGNS: JSONSchema = {
  type: 'boolean',
  description: 'the owner told you to sign',
};
/** Of an edit online that does once more what an earlier one has done (L45c). */
export const AGAIN: JSONSchema = {
  ...{ type: 'string', pattern: '^(dce|act)_\\w{26}$' },
  description: 'id that a refusal names, for the same a second time',
};
export const SOURCE: JSONSchema = {
  type: 'object',
  properties: {
    path: { type: 'string', minLength: 1, maxLength: 4096 },
    fileId: { type: 'string', maxLength: 2048 },
    account: { type: 'string' },
  },
  additionalProperties: false,
  description: 'path: as in `files`, or digest of an attachment. fileId: link or id in Drive or OneDrive',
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
  /** What it changes, as the owner calls it. */
  about: string;
  schemas: Record<string, JSONSchema>;
  summary: string;
  read(op: string, from: DocSource, args: JsonObject, ctx: ToolContext): Promise<Answer>;
  writes: Record<string, WriteOperation>;
  editor: DocumentEditor;
  /** For what this tool changes at a service. */
  online: OnlineEditor;
}): Tool {
  const writeOf = (op: string): WriteOperation | undefined =>
    Object.hasOwn(o.writes, op) ? o.writes[op] : undefined;
  /** Whether a change is one of a file here or of one at a service. An edit that is taken back knows it itself. */
  const asked = (w: WriteOperation, args: unknown, ctx: ToolContext): Asked => {
    const ask = w.ask(args as JsonObject);
    const { online } = o;
    if (ask.op === 'online' || ask.op === 'online_text') return { online, ask };
    return ask.op === 'undo' && online.has(ask.editId, ctx.threadId) ? { online, ask } : { ask };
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
      if (code === 'unsupported') {
        // These words name kinds of files and nothing out of this one.
        throw new XinuError(code, message, { notYet: message === LOCKED ? 'locked' : 'kind' });
      }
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
        {
          ...{ schema, effect, reach: 'own', deletes: false },
          ...{ labels: 'per_result', idempotent: true, timeoutMs: CALL_MS },
        },
      ]),
      ...Object.entries(o.writes).map(([op, write]): [string, Operation] => [
        op,
        {
          ...{ schema: write.schema, reach: 'own', deletes: 'by_call' },
          ...{ labels: 'per_result', timeoutMs: WRITE_MS },
          effect: (args, ctx) => {
            const a = asked(write, args, ctx);
            return 'online' in a ? 'external_effect' : effectOf(o.editor, a.ask, ctx);
          },
        },
      ]),
    ]),
    notYet: {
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
      accounts: {
        kind: 'needs_you',
        what: 'Files of Google Drive and OneDrive cannot be opened while accounts are off.',
        nearest: 'A copy that the owner attaches or puts into an opened folder can be read and changed.',
      },
      sheets: {
        kind: 'needs_you',
        what: 'Google Sheets is not switched on in the project that the owner made at Google.',
        nearest: 'One press on “Enable” in that project switches it on.',
      },
      refused: {
        kind: 'needs_you',
        what: 'The service did not take this change, and nothing was changed.',
        nearest:
          'A protected cell, a filter or a merged cell can stand against it. Without that it can go in.',
      },
      history: {
        kind: 'needs_you',
        what: 'This edit cannot be taken back here.',
        nearest: 'The history of versions at the service has the file as it was.',
      },
    },
    run(op, given, ctx) {
      const write = writeOf(op);
      if (write === undefined) return readOnce(ctx, () => run(op, given as OfFile & JsonObject, ctx));
      const a = asked(write, given, ctx);
      return 'online' in a ? onlineOnce(a.online, a.ask, ctx) : writeOnce(o.editor, a.ask, ctx);
    },
    about: o.about,
    lookup: async (_, action) => (await o.online.outcome(action.id)) ?? o.editor.outcome(action.id),
    facts(op, given, ctx) {
      const write = writeOf(op);
      if (write !== undefined) {
        const a = asked(write, given, ctx);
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
const NO_RISK = { subject: null, risks: [], account: null, machine: 'host' };
