import type { Json, JsonObject } from '@xinu/proto';
import type { DocumentEditor, EditAsk } from '../documents/editor.ts';
import { type DocFile, docFile } from '../documents/files.ts';
import { requireOwner } from '../documents/order.ts';
import { XinuError } from '../errors.ts';
import type { JSONSchema } from '../models/types.ts';
import type { Store, Tx } from '../store/index.ts';
import { effectOf, writeFacts, writeOnce } from '../tools/files/document-writes.ts';
import { type FileParts, facts, joined } from '../tools/files/parts.ts';
import { requireGoing } from '../tools/limits.ts';
import type { MadeBody, Operation, Tool, ToolContext, ToolResult, WaitEnd } from '../tools/types.ts';
import { handoffCard, handoffWords, whyOf } from './handoff.ts';
import { type FileJobs, originOf } from './job.ts';
import { MOST_INPUTS, OPTIONS, optionsOf } from './options.ts';
import { reviewCard, reviewWords } from './review.ts';
import { APPS, type AppName, NOT_YET, ONCE_UNLOCKED, SAME_BYTES, UNLOCK } from './routes.ts';
import { JobRows } from './rows.ts';
import { fileBody } from './told.ts';
import {
  type Check,
  type JobKind,
  type JobRow,
  type Output,
  WORD,
  WORKBOOK,
  isAnswered,
  isOver,
} from './types.ts';
import type { Ways } from './way.ts';

/**
 * How long a call holds its answer while the job runs (rule 33). `start` answers soon, so that the bot can say that it
 * takes a while. `status` holds long: the engine ends a run at the fourth call in a row that is the same as the one before,
 * so three of them have to last for the longest job and one before it.
 */
export const HOLD_MS = { start: 50_000, status: 600_000 };
/** The files are copied before that, and the cards are made after it. */
const AROUND_MS = 50_000;
/** The owner has a day to look at the places, or to give back a file. */
const ANSWER_MS = 24 * 60 * 60 * 1000;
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
      description: 'only when the owner asked for this app. The owner does it there and gives the file back',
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
  ways: Ways;
  store: () => Store;
  /** For tests: how long a call holds. */
  holdMs?: Partial<typeof HOLD_MS>;
}
const DESCRIPTION =
  'Work on whole PDFs, checked by a second reader before you get it: `pdf.pages` takes pages of one or more files in order, `pdf.ocr` makes a scan searchable, `pdf.to_images` draws pages, `pdf.compare` tells what changed between two versions, `pdf.redact` blacks out for good, `pdf.to_word` and `pdf.to_workbook` make a draft with the text and the tables, without the layout. `review`: the owner is shown every place, or does it in an app of their own, and you wait; never repeat in your answer what was blacked out. The owner sees each new file by itself: no `card`. Still `running`: call `status`, which waits for you. A check with `ok` null could not be made: say so. `declined`: a check failed and there is no file; say which one. `save` writes a result to a place the owner named. Pages of a file for reading: `doc`.';

const no = (row: string): ToolResult => ({
  ...{ content: [], origin: 'system', labels: joined([]), isError: true, notYet: row },
});

/** Jobs on files: pages of PDFs, words for scans, pictures, a comparison (L50a), blacking out and drafts (L50b). */
export function fileJobTool(p: ToolParts): Tool {
  const holdMs = { ...HOLD_MS, ...p.holdMs };
  const operation = (schema: JSONSchema, effect: Operation['effect'], timeoutMs: number): Operation => ({
    ...{ schema, effect, reach: 'own', labels: 'per_result', timeoutMs },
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
      app?: AppName;
    };
    const options = optionsOf(given, inputs.length);
    if (options.kind === 'pdf.pages' && options.signed !== undefined) requireOwner(p.store(), ctx.runId);
    const chosen = app === undefined ? await p.ways.chosenFor(options.kind) : null;
    if (chosen !== null && 'notYet' in chosen && chosen.notYet === UNLOCK) return no(UNLOCK);
    const row = chosen !== null && 'row' in chosen ? chosen.row : null;
    if (row === null && inputs.length > 1)
      throw new XinuError(
        'invalid_argument',
        'the owner is given one file at a time. Call this once for each',
      );
    const files: DocFile[] = [];
    for (const { path } of inputs) files.push(await docFile(p.files(), path, ctx));
    const { threadId, runId, bot, space } = ctx;
    const going = (): void => requireGoing(ctx);
    going();
    const asked = { threadId, runId, bot, space, options, files, going };
    const id = await (row === null
      ? p.jobs().handOver({ ...asked, ...offOf(options.kind, app) })
      : p.jobs().start({ ...asked, row }));
    return held(id, ctx, holdMs.start);
  }

  /** Why nobody here does it, in the words of the row that is off (rule 30). */
  const offOf = (kind: JobKind, app: AppName | undefined): { app?: AppName; why?: string } =>
    app === undefined ? { why: NOT_YET[kind]?.what ?? '' } : { app, why: whyOf(app) };

  /** Also where the owner has answered and the Mac was locked then. */
  const status = (row: JobRow, ctx: ToolContext): Promise<ToolResult> =>
    row.state === 'review' && isAnswered(row)
      ? goOn(row, ctx, holdMs.status)
      : held(row.id, ctx, holdMs.status);

  async function held(id: string, ctx: ToolContext, ms: number): Promise<ToolResult> {
    const signal = AbortSignal.any([ctx.signal, ctx.stopping]);
    const progress = (line: string): void => (signal.aborted ? undefined : ctx.progress(line));
    const row = await p.jobs().hold(id, ms, { signal, progress });
    if (row === null) throw new XinuError('not_found', 'there is no such job any more');
    signal.throwIfAborted();
    return row.state === 'review' ? waiting(row, ctx) : told(shown(row, ctx));
  }

  /** The owner has the word. The card is made once, and what stands on it is never told to the model (rule 26). */
  function waiting(row: JobRow, ctx: ToolContext, expiresAt = ctx.clock.now() + ANSWER_MS): ToolResult {
    const { id, review, handoff, labels } = row;
    if (review?.card === undefined && handoff?.card === undefined) {
      const isHandoff = handoff !== undefined;
      const make = (t: Tx): MadeBody => {
        const own = JobRows.in(t, id);
        if (own?.state !== 'review') throw new XinuError('conflict', 'this job is over');
        const [body, fallback] = bodyOf(own);
        const noted = (card: string): void =>
          JobRows.change(t, own, {
            ...(own.review === undefined ? {} : { review: { ...own.review, card } }),
            ...(own.handoff === undefined ? {} : { handoff: { ...own.handoff, card } }),
          });
        return { body, fallback, then: noted };
      };
      ctx.cards.create(
        isHandoff ? 'file_handoff' : 'redact_review',
        make,
        isHandoff ? labels : { ...labels, private: true },
      );
    }
    // The wait carries its job, as one answer may wake several calls of a run.
    return { ...told(row), wait: { needs: 'question', shown: id, expiresAt } };
  }

  /** What the owner has said, or that there was no answer. Also right for a job that is over, and when it is called again. */
  async function resume(op: string, ctx: ToolContext, { by, wait }: WaitEnd): Promise<ToolResult> {
    const id = wait.needs === 'question' ? wait.shown : undefined;
    if (id === undefined) throw new XinuError('tool_failed', 'this call has waited for no job');
    const row = rowOf(id, ctx);
    // As long as the call may take that waited.
    const ms = op === 'start' ? holdMs.start : holdMs.status;
    if (row.state !== 'review') return held(id, ctx, ms);
    if (isAnswered(row)) return goOn(row, ctx, ms);
    // The answer was for another job of this run, and the owner still has the word on this one.
    if (by === 'answer') return waiting(row, ctx, wait.expiresAt);
    await p.jobs().letGo(id, by === 'expired' ? 'expired' : 'superseded');
    return told(rowOf(id, ctx));
  }
  async function goOn(row: JobRow, ctx: ToolContext, ms: number): Promise<ToolResult> {
    requireGoing(ctx);
    if ((await p.jobs().goOn(row.id)) === 'later') return no(ONCE_UNLOCKED);
    return held(row.id, ctx, ms);
  }

  /** The owner sees each file once, whoever asks for the job again. */
  function shown(row: JobRow, ctx: ToolContext): JobRow {
    if (row.state !== 'done') return row;
    for (const [i, output] of row.outputs.entries()) {
      if (output.card !== undefined) continue;
      ctx.cards.create(
        'file',
        (t) => ({
          body: fileBody(output),
          then: (id) => JobRows.shown(t, row.id, i, id),
        }),
        row.labels,
      );
    }
    return row;
  }

  function told(row: JobRow): ToolResult {
    const { id, state, route, draft, outputs, checks, report, fault, notes, labels, review, handoff } = row;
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
      ...(review === undefined
        ? {}
        : { found: { places: review.places.length, pages: review.pages.length } }),
      ...(handoff?.why === undefined ? {} : { why: handoff.why }),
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
      kind: KIND_OF[file.mediaType],
      isAltered: kind === 'pdf.ocr' || row.route === 'owner',
      ...(file.leadsOut === undefined ? {} : { leadsOut: file.leadsOut }),
      says: [
        row.route === 'owner' ? 'Made by you, outside of Xinu Bot, of:' : `Made by ${WHAT[kind]} of:`,
        ...inputs.map((i) => `- ${i.name}`),
        ...lookedAt(checks),
        ...(row.draft ? ['A draft: its layout was not kept.'] : []),
      ],
    };
  }

  return {
    ...{ name: 'file_job', description: DESCRIPTION, load: 'deferred', notYet: NOT_YET },
    operations: {
      start: operation(START, 'internal_write', HOLD_MS.start + AROUND_MS),
      status: {
        ...operation(object({ jobId }, ['jobId']), 'read', HOLD_MS.status + AROUND_MS),
        ...{ idempotent: true, waits: true },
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
          return status(rowOf(id, ctx), ctx);
        case 'cancel': {
          // One that went on after the end of its run belongs to nobody else.
          const row = rowOf(id, ctx);
          if (row.runId !== ctx.runId && p.jobs().rows.isWanted(row))
            throw new XinuError('policy_blocked', 'this job belongs to another run, which alone can stop it');
          await p.jobs().stop(id);
          return told(rowOf(id, ctx));
        }
        default:
          return writeOnce(p.editor(), askOf(args, ctx), ctx);
      }
    },
    resume: (op, _args, ctx, end) => resume(op, ctx, end),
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
  ...{ 'pdf.to_images': 'drawing pages', 'pdf.compare': 'comparing', 'pdf.redact': 'blacking out' },
  ...{ 'pdf.to_word': 'taking the text', 'pdf.to_workbook': 'taking the tables' },
};
/** Of a file before it is saved: what was looked at, and what nobody could look at. */
function lookedAt(checks: readonly Check[]): string[] {
  const named = (is: (c: Check) => boolean): string =>
    checks
      .filter(is)
      .map((c) => c.name)
      .join(', ');
  const unseen = named((c) => c.ok !== true);
  const isLooked = checks.some((c) => c.ok === true && c.name !== SAME_BYTES);
  return [
    isLooked
      ? `Checked: ${named((c) => c.ok === true)}`
      : 'Not checked: nobody but you has looked into this file.',
    ...(unseen === '' ? [] : [`Could not be checked, so please look at it: ${unseen}`]),
  ];
}
const KIND_OF: Readonly<Record<Output['mediaType'], Extract<EditAsk, { op: 'given' }>['kind']>> = {
  ...{ 'application/pdf': 'pdf', 'image/png': 'png', [WORD]: 'docx', [WORKBOOK]: 'xlsx' },
};
/** Of a job that waits: its card, and the same in words for an app that does not know it. */
function bodyOf(row: JobRow): [body: Json, fallback: string] {
  if (row.review !== undefined) {
    const body = reviewCard(row, row.review);
    return [body as unknown as Json, reviewWords(body)];
  }
  const body = handoffCard(row);
  return [body as unknown as Json, handoffWords(body)];
}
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
