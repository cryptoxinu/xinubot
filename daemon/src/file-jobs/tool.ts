import { release } from 'node:os';
import type { Json, JsonObject } from '@xinu/proto';
import type { DocumentEditor, EditAsk } from '../documents/editor.ts';
import { type DocFile, docFile } from '../documents/files.ts';
import { requireOwner } from '../documents/order.ts';
import { XinuError } from '../errors.ts';
import type { Helper } from '../helper/client.ts';
import type { JSONSchema } from '../models/types.ts';
import type { Store } from '../store/index.ts';
import { effectOf, writeFacts, writeOnce } from '../tools/files/document-writes.ts';
import { type FileParts, facts, joined } from '../tools/files/parts.ts';
import { requireGoing } from '../tools/limits.ts';
import type { Operation, Tool, ToolContext, ToolResult } from '../tools/types.ts';
import { type FileJobs, originOf } from './job.ts';
import { MOST_INPUTS, OPTIONS, isLater, optionsOf } from './options.ts';
import { APPS, type HostState, NOT_YET, choose } from './routes.ts';
import { JobRows } from './rows.ts';
import { type JobRow, isOver } from './types.ts';

/**
 * How long a call holds its answer while the job runs (rule 33). `start` answers soon, so that the bot can say that it
 * takes a while. `status` holds long: the engine ends a run at the fourth call in a row that is the same as the one before,
 * so three of them have to last for the longest job and one before it.
 */
export const HOLD_MS = { start: 50_000, status: 600_000 };
/** The files are copied before that, and the cards are made after it. */
const AROUND_MS = 50_000;
/** The check and the writing at the place, as for every document. */
const SAVE_MS = 330_000;

const jobId: Json = { type: 'string', pattern: '^fjb_[0-9A-Z]{26}$' };
const object = (properties: Record<string, Json>, required: string[]): JSONSchema => ({
  ...{ type: 'object', properties, required, additionalProperties: false },
});
const START = object(
  {
    inputs: {
      ...{ type: 'array', minItems: 1, maxItems: MOST_INPUTS },
      items: object({ path: { type: 'string', minLength: 1, maxLength: 4096 } }, ['path']),
      description: 'path: as in `files`, or the digest of an attachment. For pdf.compare the older one first',
    },
    options: OPTIONS,
    app: {
      type: 'string',
      enum: APPS.map((a) => a.app),
      description: 'only when the owner asked for this app',
    },
  },
  ['inputs', 'options'],
);
const SAVE = object(
  {
    jobId,
    to: { type: 'string', minLength: 1, maxLength: 4096, description: 'a new file' },
    output: {
      type: 'integer',
      minimum: 1,
      description: 'which of `outputs`, from 1. Left out: the only one',
    },
  },
  ['jobId', 'to'],
);

export interface ToolParts {
  jobs: () => FileJobs;
  files: () => FileParts;
  editor: () => DocumentEditor;
  helper: () => Helper;
  store: () => Store;
  /** For tests: the version of macOS, and how long a call holds. */
  version?: string;
  holdMs?: Partial<typeof HOLD_MS>;
}
const DESCRIPTION =
  'Work on whole PDFs, checked by a second reader before you get it: `pdf.pages` takes pages of one or more files in order, `pdf.ocr` makes a scan searchable, `pdf.to_images` draws pages, `pdf.compare` tells what changed between two versions. The owner sees each new file by itself: no `card`. Still `running`: call `status`, which waits for you. `declined`: a check failed and there is no file; say which one. `save` writes a result to a place the owner named. Pages of a file for reading: `doc`.';

const no = (row: string): ToolResult => ({
  ...{ content: [], origin: 'system', labels: joined([]), isError: true, notYet: row },
});

/** Jobs on files: pages of PDFs, words for scans, pictures and a comparison (L50a). */
export function fileJobTool(p: ToolParts): Tool {
  const version = p.version ?? release();
  const holdMs = { ...HOLD_MS, ...p.holdMs };
  const operation = (schema: JSONSchema, effect: Operation['effect'], timeoutMs: number): Operation => ({
    // What it writes is a new file, and a place where something is it refuses.
    ...{ schema, effect, reach: 'own', deletes: false, labels: 'per_result', timeoutMs },
  });

  /** Of this conversation alone: what a job says holds words of its files. */
  function rowOf(id: string, ctx: Pick<ToolContext, 'threadId'>): JobRow {
    const row = p.jobs().rows.read(id);
    if (row === null || row.threadId !== ctx.threadId)
      throw new XinuError('not_found', 'there is no such job in this conversation');
    return row;
  }

  async function start(args: JsonObject, ctx: ToolContext): Promise<ToolResult> {
    const {
      inputs,
      options: given,
      app,
    } = args as unknown as {
      inputs: { path: string }[];
      options: JsonObject;
      app?: string;
    };
    if (app !== undefined) return no(app);
    const { kind } = given;
    if (isLater(kind)) return no(kind);
    const options = optionsOf(given, inputs.length);
    if (options.kind === 'pdf.pages' && options.signed !== undefined) requireOwner(p.store(), ctx.runId);
    const { locked, loggedIn } = await p.helper().call('system.session_state', {});
    const state: HostState = locked || !loggedIn ? 'locked' : 'unlocked';
    const chosen = choose(options.kind, { version, state });
    if ('notYet' in chosen) return no(chosen.notYet);
    const files: DocFile[] = [];
    for (const { path } of inputs) files.push(await docFile(p.files(), path, ctx));
    const { threadId, runId, bot, space } = ctx;
    const going = (): void => requireGoing(ctx);
    going();
    const id = await p
      .jobs()
      .start({ ...{ threadId, runId, bot, space, options, files, going }, row: chosen.row });
    return held(id, ctx, holdMs.start);
  }

  async function held(id: string, ctx: ToolContext, ms: number): Promise<ToolResult> {
    const signal = AbortSignal.any([ctx.signal, ctx.stopping]);
    const progress = (line: string): void => (signal.aborted ? undefined : ctx.progress(line));
    const row = await p.jobs().hold(id, ms, { signal, progress });
    if (row === null) throw new XinuError('not_found', 'there is no such job any more');
    signal.throwIfAborted();
    return told(shown(row, ctx));
  }

  /** The owner sees each file once, whoever asks for the job again. */
  function shown(row: JobRow, ctx: ToolContext): JobRow {
    if (row.state !== 'done') return row;
    for (const [i, { blob, name, card }] of row.outputs.entries()) {
      if (card !== undefined) continue;
      ctx.cards.create(
        'file',
        (t) => ({ body: { blob, name }, then: (id) => JobRows.shown(t, row.id, i, id) }),
        row.labels,
      );
    }
    return row;
  }

  function told(row: JobRow): ToolResult {
    const { id, state, route, draft, outputs, checks, report, fault, notes, labels } = row;
    const pictures = picturesIn(report);
    const answer: JsonObject = {
      ...{ jobId: id, state, route, draft },
      ...(outputs.length === 0
        ? {}
        : {
            outputs: outputs.map(({ blob, name, sha256, pages, leadsOut }) => ({
              ...{ blob, name, sha256 },
              ...(pages === undefined ? {} : { pages }),
              ...(leadsOut === undefined ? {} : { leadsOut }),
            })),
          }),
      checks: checks.map((c) => ({ ...c })),
      ...(report === undefined ? {} : { report }),
      ...(notes.length === 0 ? {} : { notes }),
      ...(fault === null ? {} : { code: fault.code, why: fault.message }),
    };
    return {
      content: [
        ...facts(answer),
        ...pictures.map((blob) => ({ type: 'image' as const, blob, mediaType: 'image/png' as const })),
      ],
      ...{ origin: originOf(labels), labels },
      ...(isOver(row) && !['done', 'cancelled'].includes(state) ? { isError: true } : {}),
      files: [...new Set([...outputs.map((o) => o.blob), ...pictures])],
    };
  }

  function askOf(args: unknown, ctx: ToolContext): EditAsk {
    const { jobId: id, to, output } = args as { jobId: string; to: string; output?: number };
    const row = rowOf(id, ctx);
    const { outputs, labels, inputs, checks, kind } = {
      ...row,
      inputs: row.args.inputs,
      kind: row.args.options.kind,
    };
    if (row.state !== 'done' || outputs.length === 0)
      throw new XinuError('invalid_argument', 'this job has given out no file, so there is nothing to save');
    if (output === undefined && outputs.length > 1)
      throw new XinuError(
        'invalid_argument',
        `say which one with output: this job has given out ${outputs.length}`,
      );
    const file = outputs[(output ?? 1) - 1];
    if (file === undefined)
      throw new XinuError('not_found', `this job has given out ${outputs.length} files`);
    return {
      ...{ op: 'given', to, tag: file.sha256, labels, origin: originOf(labels) },
      kind: file.mediaType === 'image/png' ? 'png' : 'pdf',
      isAltered: kind === 'pdf.ocr',
      ...(file.leadsOut === undefined ? {} : { leadsOut: file.leadsOut }),
      says: [
        `Made by ${WHAT[kind]} of:`,
        ...inputs.map((i) => `- ${i.name}`),
        `Checked: ${checks.map((c) => c.name).join(', ')}`,
      ],
    };
  }

  return {
    ...{ name: 'file_job', description: DESCRIPTION, load: 'deferred', notYet: NOT_YET },
    operations: {
      start: operation(START, 'internal_write', HOLD_MS.start + AROUND_MS),
      status: {
        ...operation(object({ jobId }, ['jobId']), 'read', HOLD_MS.status + AROUND_MS),
        idempotent: true,
      },
      cancel: operation(object({ jobId }, ['jobId']), 'internal_write', 2 * AROUND_MS),
      save: operation(
        SAVE,
        (args, ctx) => {
          try {
            return effectOf(p.editor(), askOf(args, ctx), ctx);
          } catch {
            return 'external_effect'; // the facts say what is wrong with it, and nobody is asked
          }
        },
        SAVE_MS,
      ),
    },
    async run(op, args, ctx) {
      const { jobId: id = '' } = args as { jobId?: string };
      switch (op) {
        case 'start':
          return start(args as JsonObject, ctx);
        case 'status':
          return held(rowOf(id, ctx).id, ctx, holdMs.status);
        case 'cancel': {
          if (rowOf(id, ctx).runId !== ctx.runId)
            throw new XinuError('policy_blocked', 'this job belongs to another run, which alone can stop it');
          await p.jobs().stop(id);
          return told(rowOf(id, ctx));
        }
        default:
          return writeOnce(p.editor(), askOf(args, ctx), ctx);
      }
    },
    about: 'your files',
    lookup: (_, action) => p.editor().outcome(action.id),
    facts: (op, args, ctx) =>
      op === 'save'
        ? writeFacts({ files: p.files(), editor: p.editor() }, askOf(args, ctx), ctx)
        : Promise.resolve({
            ...{ subject: null, risks: [], account: null, machine: 'host', target: {} },
            payload: contentOf(args),
          }),
    summary: (op) => SUMMARIES[op] ?? 'Working on a file',
  };
}

const SUMMARIES: Readonly<Record<string, string>> = {
  ...{ start: 'Working on a file', status: 'Waiting for the work on a file' },
  ...{ cancel: 'Stopping the work on a file', save: 'Saving a file' },
};
const WHAT: Readonly<Record<JobRow['kind'], string>> = {
  ...{ 'pdf.pages': 'taking pages', 'pdf.ocr': 'putting recognised words behind the pages' },
  ...{ 'pdf.to_images': 'drawing pages', 'pdf.compare': 'comparing' },
};
/** What the action holds: the kind, the options and the files in their order (rule 9). */
const contentOf = (args: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(args));

/** The pictures that a report names, in its own order. */
function picturesIn(report: JsonObject | undefined): string[] {
  const changed = report?.['changed'];
  return (Array.isArray(changed) ? changed : []).flatMap((c) => {
    const own = (c as { pictures?: Json }).pictures;
    return Array.isArray(own) ? own.filter((x): x is string => typeof x === 'string') : [];
  });
}
