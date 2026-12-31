import { forRead } from '../tools/paths/guard.ts';
import { lstatSync, statSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import type { Json, JsonObject, Labels, Origin } from '@xinu/proto';
import type { CloudFiles } from '../connections/files/types.ts';
import { defineFaultPoints, faultAt } from '../engine/fault.ts';
import { dayOf, ownerZone } from '../engine/zone.ts';
import { Quoted, XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import type { Store } from '../store/index.ts';
import { placeAttachments } from '../tools/files/attachments.ts';
import { placeOf, requireHost } from '../tools/files/host-folder.ts';
import { sha256 } from '../tools/files/hash.ts';
import { type Seen, saysKept } from '../tools/files/kept.ts';
import {
  type FileParts,
  asNamed,
  holdOf,
  isFree,
  isUnopened,
  joined,
  nameOf,
  readable,
  requireOpen,
} from '../tools/files/parts.ts';
import { isDigest } from '../tools/files/read.ts';
import { lookAt } from '../tools/files/reading.ts';
import { present, presentAt, replaceFile } from '../tools/files/safe-write.ts';
import type { Starts } from '../tools/files/starts.ts';
import { judged } from '../tools/files/unasked-document.ts';
import { isFromOutside } from '../tools/labels.ts';
import { requireGoing } from '../tools/limits.ts';
import type { Resolved } from '../tools/paths/guard.ts';
import type { ToolContext } from '../tools/types.ts';
import type { Separator } from './csv/read.ts';
import {
  type DiffLine,
  type LocalChange,
  type TextChange,
  arrangedOf,
  beginsAsFormula,
  valuesOf,
} from './edits.ts';
import { type DocFile, docFile, madeFile } from './files.ts';
import { SOURCES } from './request.ts';
import type { EditJournal, EditKind, EditRow, EditState } from './journal.ts';
import { DocFault, LOCKED } from './limits.ts';
import type { NewFile } from './make/spec.ts';
import { isOrdered, requireOwner } from './order.ts';
import { type ParserProcess, type Source, type Sources, Unread, type Worked } from './parser-process.ts';
import type { FieldValues, FilledField } from './pdf/change.ts';
import type { DocSource, DocText } from './reader.ts';
import { onlineFile } from './online/source.ts';
import type { OnlineChange } from './online/asks.ts';
import { tellingWaits } from './online/waiting.ts';
import type { OwnersWord } from './signed.ts';
import type { Change } from './work.ts';

const POINTS = ['doc_before_row', 'doc_after_row', 'doc_written', 'doc_to_copy', 'doc_before_end'] as const;
FAULT: defineFaultPoints('L45b', POINTS);

/**
 * Code makes the change, for a tracker that the owner keeps in step with this file (L94, rule 12). It goes into the file
 * itself or nowhere, and no conversation hears of what stands there. `labels`: what the values bring with them. `records`: the
 * rows that they are from, with which what is kept of the edit goes.
 */
export interface ByCode {
  labels: Labels;
  records?: readonly string[];
}
/** What a tool asks for. `to` of a changed table: in the place of the old file unless a copy was asked for. */
export type EditAsk =
  | {
      op: 'cells';
      path: string;
      baseTag: string;
      changes: LocalChange[];
      separator?: Separator;
      isCopy: boolean;
      /** What the owner has said of this file, where it looks signed (R-548), and whether they have ordered to sign it (R-710). */
      onSigned?: OwnersWord;
      signs?: true;
      byCode?: ByCode;
    }
  | {
      op: 'text';
      path: string;
      baseTag: string;
      change: TextChange;
      isUntracked: boolean;
      onSigned?: OwnersWord;
      signs?: true;
    }
  | {
      op: 'fill';
      path: DocSource;
      fields: FieldValues;
      onSigned?: OwnersWord;
      signs?: true;
      /** The picture of the owner's signature, for one field. */
      signature?: { path: DocSource; field: string };
      to: string;
    }
  | {
      op: 'pages';
      path: DocSource;
      keep?: string;
      add?: { path: DocSource; pages: string };
      onSigned?: OwnersWord;
      to: string;
    }
  | { op: 'make'; file: NewFile; signs?: true; to: string }
  /** Bytes that were made and checked elsewhere (L50) and lie in the store. `says`: how, for whoever is asked. */
  | {
      op: 'given';
      to: string;
      tag: string;
      kind: 'pdf' | 'png' | 'docx' | 'xlsx' | 'pptx';
      labels: Labels;
      origin: Origin;
      isAltered: boolean;
      /** What in it leads outside by itself as soon as somebody opens it. */
      leadsOut?: string[];
      says: string[];
    }
  | { op: 'undo'; editId: string };

/** All that a change would do, worked out and checked before anybody is asked. Nothing is written by it. */
export interface Plan {
  kind: EditKind;
  at: Resolved;
  old: { data: Uint8Array; sha256: string; mode: number } | null;
  next: Buffer;
  tag: string;
  beforeTag: string | null;
  /** Why the result is a file beside the old one. */
  why?: string;
  labels: Labels;
  origin: Origin;
  lines: DiffLine[];
  /** For the model, beside the lines: counts, what was not found, notes. */
  told: JsonObject;
  /** Places of the old file that the owner has to look at, each as a PNG. */
  pictures: Buffer[];
  ownFlag: boolean;
  /** What the new file holds was changed or written by a bot. */
  isAltered: boolean;
  /** Whether the version before, or nothing, can be put back later. */
  keeps: boolean;
  /** Whether it is a document that anybody may change unasked where it is kept (R-155). */
  isPlain: boolean;
  starts: Starts | undefined;
  undoes?: string;
  /** Where the file itself cannot be changed after all, nothing is: no copy is made. */
  isOnlyThere?: true;
  /** The rows of a tracker whose values it writes. */
  records?: readonly string[];
}
export interface Edited {
  answer: JsonObject;
  path: string;
  tag: string;
  labels: Labels;
  origin: Origin;
  pictures: Buffer[];
  /**
   * `written`: the new bytes were read at their place afterwards. `crossed`: somebody saved over them at once, so they stand
   * nowhere. `unseen`: nobody could read what stands there.
   */
  seen: Seen;
}

/**
 * For code of the daemon that needs the bytes of a document and publishes them itself. Both results were checked by a
 * second process, as those of the tools are.
 */
export interface Formats {
  /** `isUntrusted`: words of somebody else are in it, so nothing in it becomes a formula. */
  build(
    file: NewFile,
    o: { isUntrusted: boolean; signal: AbortSignal; pictures?: readonly Uint8Array[] },
  ): Promise<Built>;
  read: DocText['read'];
  /** The file with the change, always as new bytes. `told` says what was not found or shows old numbers. */
  patch(file: { name: string; bytes: Uint8Array }, change: Change, signal: AbortSignal): Promise<Built>;
}
export interface Built {
  bytes: Buffer;
  sha256: string;
  told: JsonObject;
}

/** A changed file whose place somebody else finds. */
export interface Changed extends Pick<Plan, 'lines' | 'told'> {
  bytes: Buffer;
  tag: string;
  /** The digest of the file that it was made of. */
  beforeTag: string;
  /** A signature went with the change, or something in the file may be one. */
  isSigned: boolean;
}

export interface EditorParts {
  /** Null while no account can be connected. */
  cloud: () => CloudFiles | null;
  files: () => FileParts;
  store: () => Store;
  parser: ParserProcess;
  journal: EditJournal;
  clock: Clock;
  /** Whether edited workbooks were looked at by hand in Excel and Numbers (E20). Until then a change goes into a copy. */
  workbooksChecked: boolean;
}

const NOT_CHECKED =
  'edited workbooks have not been checked by hand in Excel and Numbers yet, so the change is in a copy and the file itself stays as it is';
const WAS_SIGNED = 'the file is signed, so the change is in a copy and the file itself stays as it is';
const MAY_BE_SIGNED =
  'nobody can tell whether the file is signed, so the change is in a copy and the file itself stays as it is';
const IS_OPEN = 'the file is open in another program';
/** Plans that wait for their run, so that a file is not worked out twice within one call. */
const MOST_PLANS = 2;
/** Bytes of all plans that wait. A larger one is worked out again when it runs. */
const MOST_WAITING = 64 * 1024 * 1024;
const sizeOf = ({ next, old }: Plan): number => next.length + (old?.data.length ?? 0);
const CROSSED_TWICE =
  'another program saved over the copy as well, so the change stands in no file. Tell the owner, and make it again when that program is done';
const UNSEEN =
  'it was written, but the file could not be read again afterwards, so nobody has seen that it is whole';

type Written = Omit<Worked, 'made'> & { made: Buffer; tag: string };
/** What becomes of a file once it is known, without the place that it goes to. */
type Draft = Pick<
  Plan,
  'next' | 'tag' | 'beforeTag' | 'labels' | 'origin' | 'lines' | 'told' | 'pictures' | 'ownFlag' | 'isAltered'
>;

/** Changes documents and makes new ones, in the workspace or in a folder that the owner opened for writing (L45b). */
export class DocumentEditor implements Pick<Formats, 'build' | 'patch'> {
  readonly #p: EditorParts;
  readonly #plans = new Map<string, Plan>();

  constructor(p: EditorParts) {
    this.#p = p;
  }

  async build(file: NewFile, o: Parameters<Formats['build']>[1]): Promise<Built> {
    const { isUntrusted, pictures = [] } = o;
    if (pictures.length > SOURCES.length)
      throw new XinuError('too_large', `a document takes ${SOURCES.length} pictures at most`);
    const files = Object.fromEntries(
      pictures.map((bytes, i) => [SOURCES[i], madeFile(`picture ${i + 1}.jpg`, bytes)]),
    ) as Sources;
    const made = { ...file, ...(pictures.length === 0 ? {} : { pictures: pictures.length }) } as NewFile;
    return built(await this.#work(files, { op: 'make', file: made, isUntrusted }, o).catch(told));
  }
  async patch(
    file: { name: string; bytes: Uint8Array },
    change: Change,
    signal: AbortSignal,
  ): Promise<Built> {
    const input = madeFile(file.name, file.bytes);
    const done = await this.#work({ input }, change, { signal }).catch(told);
    if (this.#isUnchecked(change.op, done.kind))
      throw new XinuError(
        'unsupported',
        'edited workbooks have not been checked by hand in Excel and Numbers yet, so none is handed on',
      );
    return built(done);
  }

  /** Works a change out on a file that lies at a service, and checks it. Nothing is written (L45c, rule 33). */
  async changed(file: Source, change: Change, ctx: ToolContext, baseTag?: string): Promise<Changed> {
    if ('onSigned' in change && change.onSigned !== undefined) requireOwner(this.#p.store(), ctx.runId);
    const done = await this.#work({ input: file }, change, ctx, baseTag).catch(told);
    const [of, isUnsure] = [toldOf(done.answer), done.answer['isUnsure'] === true];
    return {
      ...{ bytes: done.made, tag: done.tag, beforeTag: done.tags.input ?? '', ...of },
      isSigned: of.told['takenOut'] !== undefined || isUnsure,
    };
  }

  /**
   * It signs for the owner, and nothing that they wrote or said led to this run. Then they are asked once, and with their
   * order it is done (R-710).
   */
  isSignedUnasked(ask: EditAsk | OnlineChange, ctx: Pick<ToolContext, 'runId'>): boolean {
    return 'signs' in ask && ask.signs === true && !isOrdered(this.#p.store(), ctx.runId);
  }

  /** Whether it is written outside of the workspace. Throws for a place where nothing may be written. */
  isOutside(ask: EditAsk, ctx: ToolContext): boolean {
    const { guard } = this.#p.files();
    const zoneOf = (path: string): string =>
      isDigest(path) ? 'workspace' : forRead(guard, path, ctx.runId).zone;
    if ('to' in ask) return zoneOf(ask.to) !== 'workspace';
    if (ask.op === 'undo') {
      const row = this.#p.journal.read(ask.editId, ctx.threadId);
      return row !== null && row.path !== '' && zoneOf(row.path) === 'folder_write';
    }
    // What lies in a folder that is open for reading alone comes into the workspace as a copy.
    return zoneOf(ask.path) !== 'workspace' && zoneOf(ask.path) !== 'folder_read';
  }

  async plan(ask: EditAsk, ctx: ToolContext): Promise<Plan> {
    const key = this.#keyOf(ask, ctx);
    const plan = await this.#make(ask, ctx).catch(told);
    this.#plans.delete(key);
    this.#plans.set(key, plan);
    // The newest that fit stay.
    let size = 0;
    [...this.#plans].reverse().forEach(([k, waiting], i) => {
      size += sizeOf(waiting);
      if (i >= MOST_PLANS || size > MOST_WAITING) this.#plans.delete(k);
    });
    return plan;
  }

  async run(ask: EditAsk, ctx: ToolContext): Promise<Edited> {
    const key = this.#keyOf(ask, ctx);
    const planned = this.#plans.get(key);
    this.#plans.delete(key);
    const plan =
      planned === undefined ? await this.#make(ask, ctx).catch(told) : await this.#again(planned, ask, ctx);
    const allowed = ctx.approved?.target;
    if (plan.at.inWorkspace === undefined && allowed === undefined)
      throw new XinuError('policy_blocked', 'this write was not allowed');
    const isSame =
      allowed?.['path'] === plan.at.real &&
      allowed['oldSha256'] === (plan.old?.sha256 ?? null) &&
      allowed['newSha256'] === plan.tag;
    if (allowed !== undefined && !isSame)
      throw new XinuError(
        'conflict',
        'the file, or what stands around it, is not what it was when this was allowed. Read it again; nothing was changed',
      );
    if ((saysKept(allowed) && !plan.keeps) || (allowed?.['plain'] === true && !plan.isPlain))
      throw new XinuError(
        'conflict',
        'it was allowed because it can be taken back, which does not hold any more. Try again; nothing was changed',
      );
    this.#p.files().room();
    return this.#carryOut(plan, ctx);
  }

  /** What became of an action after a stop: the files themselves say it. */
  async outcome(actionId: string): Promise<'applied' | 'in_part' | 'not_applied' | 'unknown'> {
    const { journal } = this.#p;
    const row = journal.ofAction(actionId);
    // It is written down before the first byte of the file. No set has these rows, so after a restore that proves nothing.
    if (row === null) return journal.standing(actionId).isOfNow ? 'not_applied' : 'unknown';
    // It is too old for anything to be left of it but its days.
    if (row.path === '') return 'unknown';
    void this.#p.files().kept.resume();
    if (row.state !== 'staged' && row.state !== 'overwritten') return 'applied';
    const now = await this.#digestAt(row);
    if (now === undefined) return 'unknown';
    // Somebody saved over it once already. Only what stands there now says whether the copy of it is whole.
    if (row.state === 'overwritten') return now === row.afterTag ? 'applied' : 'in_part';
    return (await journal.settle(row.id, this.#digestAt))
      ? 'applied'
      : now === row.beforeTag || now === null
        ? 'not_applied'
        : 'unknown';
  }

  /** What was read into the conversation since counts for how a text goes into a file, and makes it another plan. */
  #keyOf(ask: EditAsk, ctx: ToolContext): string {
    return JSON.stringify([ctx.runId, this.#p.files().labels(ctx.threadId).untrusted, ask]);
  }
  /** The bytes stay; the place and whether anybody has to be asked are looked at afresh. */
  async #again(plan: Plan, ask: EditAsk, ctx: ToolContext): Promise<Plan> {
    const at = readable(this.#p.files(), plan.at.real, ctx.runId);
    if (at.real !== plan.at.real || at.zone !== plan.at.zone || at.folderId !== plan.at.folderId)
      throw new XinuError('conflict', 'the folder is not what it was; nothing was changed');
    return { ...plan, ...(await this.#judge({ ...plan, at }, ask, ctx)) };
  }

  async #make(ask: EditAsk, ctx: ToolContext): Promise<Plan> {
    const p = this.#p.files();
    // This may be the first that a run does with files, and until then it has no workspace.
    await placeAttachments(p, ctx);
    const context = codeOf(ask)?.labels ?? p.labels(ctx.threadId);
    if (ask.op === 'undo') return this.#planUndo(ask.editId, ctx);
    if (ask.op === 'given') {
      const { to, tag, kind, origin, isAltered } = ask;
      const at = await this.#newPlace(to, kind, ctx);
      return this.#placed(ask, ctx, {
        ...{ kind: 'new', at, beforeTag: null, origin, isAltered, lines: [], ownFlag: false, pictures: [] },
        ...{
          labels: joined([context, ask.labels]),
          next: await this.#earlier(tag, ctx, notThere),
          tag,
          told: filled({ leadsOut: ask.leadsOut }),
        },
      });
    }
    if (ask.op === 'make') {
      const { file, to } = ask;
      const at = await this.#newPlace(to, file.kind, ctx);
      const given = 'sheets' in file ? file.sheets.flatMap((s) => s.rows.flat()) : [];
      const change: Change = {
        ...{ op: 'make', file, ...signsOf(ask) },
        // The tool lets only a text begin like a formula (`typedValue`).
        isUntrusted: context.untrusted || given.some(beginsAsFormula),
      };
      const done = await this.#work({}, change, ctx);
      const open = done.answer['open'];
      return this.#placed(ask, ctx, {
        ...{ kind: 'new', at, beforeTag: null, labels: context, origin: 'agent', lines: [], ownFlag: false },
        ...{ isAltered: true, next: done.made, tag: done.tag, pictures: [] },
        told: open === 0 || open === undefined ? {} : { formulasToCalculate: open },
      });
    }

    if ('onSigned' in ask && ask.onSigned !== undefined) requireOwner(this.#p.store(), ctx.runId);
    const source = await this.#source(ask.path, ctx);
    // Code must preserve literal text.
    const change = changeOf(ask, context.untrusted && codeOf(ask) === undefined);
    const second = ask.op === 'pages' ? ask.add : ask.op === 'fill' ? ask.signature : undefined;
    const other = second === undefined ? null : await this.#source(second.path, ctx);
    const files: Sources = { input: source.file, ...(other === null ? {} : { other: other.file }) };
    let done = await this.#work(files, change, ctx, 'baseTag' in ask ? ask.baseTag : undefined);
    const { journal } = this.#p;
    const isOfAltered = Object.values(done.tags).some((tag) => journal.isAltered(tag));
    // Only the bytes that were read say that a bot has changed one of the files, so that an old signature must not come beside it.
    if (change.op === 'pages' && other !== null && isOfAltered)
      done = await this.#work(files, { ...change, isAltered: true }, ctx);
    const beforeTag = done.tags.input ?? '';
    const known = [
      await source.file.knownOf(beforeTag),
      ...(other === null ? [] : [await other.file.knownOf(done.tags.other ?? '')]),
    ];
    // An answer names what stands in the file, so the conversation must have it already. Of a picture it says nothing.
    if (
      known
        .slice(0, ask.op === 'fill' ? 1 : 2)
        .some(
          ({ labels }) =>
            (labels.private && !context.private) ||
            (labels.untrusted && !context.untrusted) ||
            (isFromOutside(labels) && !isFromOutside(context)),
        )
    )
      throw new XinuError('conflict', 'read the file first in this conversation. Nothing was changed');
    const { pictures } = done.answer;
    const draft: Draft = {
      ...{ next: done.made, tag: done.tag, beforeTag, ...toldOf(done.answer) },
      labels: joined([context, ...known.map((k) => k.labels)]),
      origin: known.some((k) => k.origin === 'untrusted') ? 'untrusted' : 'agent',
      pictures: ((pictures ?? []) as string[]).map((p) => Buffer.from(p, 'base64')),
      ownFlag:
        (done.stated?.manifest.some((s) => s.kind === 'calc_flag') ?? false) || journal.isOurFlag(beforeTag),
      isAltered: change.op !== 'pages' || isOfAltered,
    };
    if ('to' in ask)
      return this.#placed(ask, ctx, { ...draft, kind: 'new', at: await this.#newPlace(ask.to, 'pdf', ctx) });
    return this.#besideOrIn(ask, ctx, {
      ...draft,
      source,
      isUnchecked: this.#isUnchecked(ask.op, done.kind),
      isUnsure: done.answer['isUnsure'] === true,
    });
  }

  /** In the place of the old file where that is sound, and beside it everywhere else (rules 19, 21 and 25). */
  async #besideOrIn(
    ask: Extract<EditAsk, { op: 'cells' | 'text' }>,
    ctx: ToolContext,
    d: Draft & { source: { file: DocFile; at: Resolved | null }; isUnchecked: boolean; isUnsure: boolean },
  ): Promise<Plan> {
    const { source, isUnchecked, isUnsure, ...draft } = d;
    const { at } = source;
    const byCode = codeOf(ask);
    const beside = async (why?: string): Promise<Plan> => {
      // The owner closes it sooner or later. Everything else stays as it is until they do something about it.
      if (byCode !== undefined) throw new XinuError(why === IS_OPEN ? 'conflict' : 'unsupported', why ?? '');
      return this.#placed(ask, ctx, {
        ...{ ...draft, kind: 'copy', at: await this.#copyOf(at, source.file.name, 'edited', ctx) },
        ...(why === undefined ? {} : { why }),
      });
    };
    if (ask.op === 'text') return beside();
    if (at === null) return beside('a file that came with a message stays as it came');
    if (ask.isCopy) return beside();
    if (draft.told['takenOut'] !== undefined) return beside(WAS_SIGNED);
    if (isUnsure) return beside(MAY_BE_SIGNED);
    const now = await presentAt(at, this.#p.files().host);
    if (now?.sha256 !== draft.beforeTag) throw changedSince();
    const why = await this.#whyNot(at, now);
    if (why !== null) return beside(why);
    if (isUnchecked && !this.#p.journal.isOurs(at.real, now.sha256)) return beside(NOT_CHECKED);
    return this.#placed(ask, ctx, {
      ...{ ...draft, kind: 'in_place', at, old: now },
      ...(byCode === undefined ? {} : { isOnlyThere: true, records: byCode.records ?? [] }),
    });
  }

  async #planUndo(editId: string, ctx: ToolContext): Promise<Plan> {
    const { journal } = this.#p;
    const row = journal.read(editId, ctx.threadId);
    if (row === null) throw new XinuError('not_found', 'there is no such edit in this conversation');
    if (row.path === '') throw notKept();
    if (row.kind !== 'in_place')
      throw new XinuError(
        'invalid_argument',
        `this edit made the file ${basename(row.path)} and left every other one as it was, so there is nothing to put back`,
      );
    if (row.state === 'undone') throw new XinuError('conflict', 'this edit is undone already');
    // What lay in the workspace of another run comes as a copy into this one.
    const isOfOther = row.runId !== ctx.runId && this.#isOfWorkspace(row);
    const at = isOfOther ? null : this.#stillOpen(row.path, ctx);
    const next = await this.#earlier(row.earlier ?? row.beforeTag ?? '', ctx);
    const now = at === null ? null : await presentAt(at, this.#p.files().host);
    if (now !== null && now.sha256 === row.beforeTag)
      throw new XinuError('conflict', 'the file holds the version before this edit already');
    const draft: Draft = {
      ...{ next, tag: sha256(next), beforeTag: row.afterTag, labels: row.labels, origin: 'untrusted' },
      lines: (row.diff as unknown as DiffLine[]).map(({ sheet, ref, before, after, column, row: name }) => ({
        ...{ sheet, ref, before: after, after: before },
        ...(column === undefined ? {} : { column }),
        ...(name === undefined ? {} : { row: name }),
      })),
      ...{ told: {}, pictures: [], ownFlag: journal.isOurFlag(sha256(next)) },
      isAltered: journal.isAltered(sha256(next)),
    };
    const ask: EditAsk = { op: 'undo', editId };
    const why =
      now === null || at === null
        ? 'the file is not where it was'
        : now.sha256 !== row.afterTag
          ? 'the file has changed since this edit'
          : await this.#whyNot(at, now);
    if (why === null && at !== null)
      return this.#placed(ask, ctx, { ...draft, kind: 'in_place', at, old: now, undoes: editId });
    return this.#placed(ask, ctx, {
      ...{ ...draft, kind: 'copy', why: why ?? '' },
      at: await this.#copyOf(at, basename(row.path), 'before', ctx),
    });
  }

  readonly #digestAt = async (row: EditRow): Promise<string | null | undefined> => {
    try {
      const p = this.#p.files();
      const at = forRead(p.guard, row.path, row.runId);
      if (at.hostChoice) return (await presentAt(at, p.host))?.sha256 ?? null;
      return digestAt(row);
    } catch {
      return undefined;
    }
  };
  #isOfWorkspace({ path, runId }: EditRow): boolean {
    try {
      return forRead(this.#p.files().guard, path, runId).zone === 'workspace';
    } catch (e) {
      if (e instanceof XinuError) return false; // it lies in a folder of another space
      throw e;
    }
  }
  /** Undo gives nothing out of a folder that the owner has closed since (as the keeper of plain files, `kept.ts`). */
  #stillOpen(path: string, ctx: ToolContext): Resolved {
    const closed = new XinuError(
      'policy_blocked',
      `the folder of ${basename(path)} is not open for writing now, so nothing was put back. Tell the owner: once they open it for writing again, this edit can be undone while the version before is kept`,
    );
    try {
      const at = readable(this.#p.files(), path, ctx.runId);
      if (!isUnopened(at)) return at;
    } catch (e) {
      if (!(e instanceof XinuError)) throw e;
    }
    throw closed;
  }

  async #earlier(tag: string, ctx: ToolContext, isGone = notKept): Promise<Buffer> {
    try {
      const all = Buffer.concat(await Array.fromAsync(ctx.blobs.open(tag)));
      if (sha256(all) === tag) return all;
    } catch (e) {
      if (!(e instanceof XinuError)) throw e;
    }
    throw isGone();
  }

  async #placed(
    ask: EditAsk,
    ctx: ToolContext,
    d: Omit<Plan, 'keeps' | 'isPlain' | 'starts' | 'old'> & { old?: Plan['old'] },
  ): Promise<Plan> {
    const plan = { old: null, ...d };
    return { ...plan, ...(await this.#judge(plan, ask, ctx)) };
  }

  async #judge(
    plan: Pick<Plan, 'at' | 'old' | 'next' | 'labels' | 'told'>,
    ask: EditAsk,
    ctx: ToolContext,
  ): Promise<Pick<Plan, 'keeps' | 'isPlain' | 'starts' | 'labels'>> {
    const p = this.#p.files();
    // What the conversation has read since has no part in a change that code makes.
    const labels = codeOf(ask) === undefined ? joined([plan.labels, p.labels(ctx.threadId)]) : plan.labels;
    const { at } = plan;
    if (at.inWorkspace !== undefined) return { keeps: true, isPlain: false, starts: undefined, labels };
    // An editor or an agent finds it by the name that the bot gave, too, when that leads there through a link.
    const given = 'to' in ask ? ask.to : 'path' in ask ? ask.path : at.real;
    const named = join(dirname(asNamed(given, at.real)), basename(at.real));
    const what = await judged(p, { ...plan, named, labels, texts: textsIn(ask) }, ctx);
    const keeps = !isUnopened(at) && p.kept.hasRoomFor(plan.old?.data.length ?? 0);
    // Whoever has rows taken out or moved sees which ones before it happens (rule 15b).
    const isArranged = ask.op === 'cells' && arrangedOf(ask.changes) !== null;
    const isPlain = keeps && what.isPlain && !reachesOut(plan.told) && !isArranged;
    return { keeps, isPlain, starts: what.starts, labels };
  }

  /** Why the old file cannot change places with the new one, in words for the owner, or null when it can. */
  async #whyNot(at: Resolved, now: { data: Uint8Array; mode: number }): Promise<string | null> {
    if (at.inWorkspace !== undefined)
      return at.inWorkspace.startsWith('files/in/')
        ? 'a file that came with a message stays as it came'
        : null;
    const p = this.#p.files();
    if (at.zone === 'folder_read') return 'the owner has opened this folder for reading only';
    if ((await p.diskOf(at.real).catch(() => null)) !== 'apfs')
      return 'the disk that it lies on cannot exchange two files in one step';
    const place = await p.placeOf(at.real).catch(() => ({ state: 'unknown' as const }));
    if (place.state === 'copied')
      return `${place.by} keeps a copy of this folder and could mix up two versions`;
    if (place.state === 'shared')
      return 'other people can open it, and two of you could save at the same time';
    if (place.state === 'unknown')
      return 'it could not be told whether a service keeps a copy of this folder';
    const lock = at.hostChoice ? null : lockBeside(at.real);
    if (lock !== null) return IS_OPEN;
    if ((now.mode & 0o200) === 0) return 'the file is protected against changes';
    return p.kept.hasRoomFor(now.data.length) ? null : 'there is no room to keep the version before';
  }

  async #source(path: DocSource, ctx: ToolContext): Promise<{ file: DocFile; at: Resolved | null }> {
    if (typeof path !== 'string') {
      const cloud = this.#p.cloud();
      const file = await tellingWaits(cloud, ctx, this.#p.store, () => onlineFile(cloud, path, ctx));
      return { file, at: null };
    }
    const p = this.#p.files();
    const file = await docFile(p, path, ctx);
    if (isDigest(path)) return { file: { ...file, name: this.#nameOfBlob(path) ?? file.name }, at: null };
    const at = await lookAt(p, path, ctx);
    if (!isFree(at))
      throw new XinuError(
        'policy_blocked',
        `${path} is in no folder that the owner has opened. Take a copy into your workspace first (files_write, move), and work on that`,
      );
    return { file, at };
  }
  #nameOfBlob(digest: string): string | undefined {
    const row = this.#p
      .store()
      .readTx((r) =>
        r.prepare('SELECT name FROM doc_files WHERE place = ? AND name <> tag').get([`blob:${digest}`]),
      );
    return row === undefined ? undefined : String(row['name']);
  }

  async #exists(at: Resolved): Promise<boolean> {
    if (!at.hostChoice) return isThere(at.real);
    try {
      await requireHost(this.#p.files().host)().call('files.stat', { place: placeOf(at) });
      return true;
    } catch (e) {
      if (e instanceof XinuError && e.code === 'not_found') return false;
      throw e;
    }
  }
  /** A place for a file that is not there yet. `create` writes over nothing (rule 24). */
  async #newPlace(path: string, kind: string, ctx: ToolContext): Promise<Resolved> {
    if (extname(path).toLowerCase() !== `.${kind}`)
      throw new XinuError('invalid_argument', `the name of the new file must end in .${kind}`);
    const at = readable(this.#p.files(), path, ctx.runId);
    if (at.unreached !== undefined) throw at.unreached;
    if (await this.#exists(at))
      throw new XinuError('conflict', `${path} is there already. Give the new file another name`);
    return at;
  }

  /** `Budget (edited 2027-01-15).xlsx`, beside the file, or in the workspace where nothing may be written beside it. */
  async #copyOf(
    at: Resolved | null,
    name: string,
    word: 'edited' | 'before',
    ctx: ToolContext,
  ): Promise<Resolved> {
    const p = this.#p.files();
    const isBeside =
      at !== null &&
      (at.zone === 'folder_write' ||
        (at.inWorkspace !== undefined && !at.inWorkspace.startsWith('files/in/')));
    const { clock, store } = this.#p;
    const day = dayOf(
      clock.now(),
      store().readTx((r) => ownerZone(r)),
    ).name;
    const kind = extname(name);
    const stem = firstBytes(basename(name, kind), 180);
    // The owner has allowed one name. It stays, also when the day is another one by now.
    const allowed = ctx.approved?.target['path'];
    if (typeof allowed === 'string') {
      const [head, tail] = [`${stem} (${word} `, `)${kind}`];
      const named = basename(allowed);
      const isOne =
        named.startsWith(head) &&
        named.endsWith(tail) &&
        /^\d{4}-\d\d-\d\d(?: \d+)?$/.test(named.slice(head.length, -tail.length));
      if (isOne) {
        const copy = readable(p, isBeside ? join(dirname(at.real), named) : named, ctx.runId);
        if (copy.real === allowed && !(await this.#exists(copy))) return copy;
      }
    }
    for (let n = 1; ; n++) {
      const file = `${stem} (${word} ${day}${n === 1 ? '' : ` ${n}`})${kind}`;
      const copy = readable(p, isBeside ? join(dirname(at.real), file) : file, ctx.runId);
      if (!(await this.#exists(copy))) return copy;
    }
  }

  #isUnchecked(op: Change['op'], kind: string): boolean {
    return op === 'cells' && kind.startsWith('xls') && !this.#p.workbooksChecked;
  }

  /** One process does the work, and another one that shares nothing with it checks what came of it (rule 18). */
  async #work(
    files: Sources,
    change: Change,
    { signal }: Pick<ToolContext, 'signal'>,
    baseTag?: string,
  ): Promise<Written> {
    const parser = {
      work: (...given: Parameters<ParserProcess['work']>): Promise<Worked> =>
        this.#p.parser.work(...given).catch(async (e: unknown) => {
          throw e instanceof Unread ? await quoting(e, files) : e;
        }),
    };
    const done = await parser.work(files, { work: { is: 'write', change }, signal });
    const { made } = done;
    if (made === undefined) throw new XinuError('tool_failed', 'no file came of it');
    if (baseTag !== undefined && done.tags.input !== baseTag) throw changedSince();
    const tag = sha256(made);
    const { input } = files;
    const isNew = change.op === 'make' || input === undefined;
    const next = madeFile(isNew ? `new.${done.kind}` : input.name, made);
    const { stated } = done;
    const checked = await parser.work(
      { ...files, next },
      { work: { is: 'check', change }, ...(stated === undefined ? {} : { stated }), signal },
    );
    for (const name of ['input', 'other'] as const)
      if (checked.tags[name] !== done.tags[name]) throw changedSince();
    return { ...done, made, tag, answer: { ...done.answer, ...checked.answer } };
  }

  /** The row first, then the file, then the row again; and where somebody was faster, the edit as a copy (rule 20). */
  async #carryOut(plan: Plan, ctx: ToolContext): Promise<Edited> {
    const { journal } = this.#p;
    FAULT: await faultAt('doc_before_row');
    const id = journal.stage(
      {
        ...{ threadId: ctx.threadId, runId: ctx.runId, actionId: ctx.key ?? null, kind: plan.kind },
        ...{ path: plan.at.real, beforeTag: plan.beforeTag, afterTag: plan.tag, ownFlag: plan.ownFlag },
        isAltered: plan.isAltered,
        ...{ diff: plan.lines as unknown as Json[], labels: plan.labels },
        ...(plan.records === undefined ? {} : { records: plan.records }),
      },
      plan.kind === 'in_place' && plan.at.inWorkspace !== undefined ? (plan.old?.data ?? null) : null,
    );
    FAULT: await faultAt('doc_after_row');
    let state: Exclude<EditState, 'staged' | 'undone'> = 'settled';
    let { at, why } = plan;
    let seen: Seen = 'unseen';
    // While somebody was asked, an app may have opened the file.
    const closed = plan.kind === 'in_place' && plan.old !== null ? await this.#whyNot(at, plan.old) : null;
    try {
      if (closed === null) seen = await this.#put(plan, at, ctx);
      else why = closed;
      FAULT: await faultAt('doc_written');
      if (seen === 'crossed') {
        state = 'overwritten';
        why = 'another program saved the file right after the edit, and what it saved stands there now';
      }
    } catch (e) {
      if (!(e instanceof XinuError) || e.code !== 'conflict' || plan.kind !== 'in_place') {
        await journal.settle(id, this.#digestAt);
        throw e;
      }
      state = 'conflict';
      why = 'the file was saved by another program meanwhile, and that version stands there untouched';
    }
    if (plan.isOnlyThere === true && (state !== 'settled' || closed !== null)) {
      // What was saved over it is the newer word of the owner.
      if (state === 'overwritten') journal.end(id, state);
      else journal.drop(id);
      throw new XinuError('conflict', why ?? '');
    }
    const isCopy = plan.kind === 'copy' || state !== 'settled' || closed !== null;
    if (state !== 'settled' || closed !== null) {
      try {
        at = await this.#copyOf(
          plan.at,
          basename(plan.at.real),
          plan.undoes === undefined ? 'edited' : 'before',
          ctx,
        );
        journal.turnsToCopy(id, at.real);
        FAULT: await faultAt('doc_to_copy');
        seen = await this.#put({ ...plan, old: null }, at, ctx);
      } catch (e) {
        await journal.settle(id, this.#digestAt);
        throw e;
      }
    }
    FAULT: await faultAt('doc_before_end');
    // What stands at the last place is what was read there, and nothing else counts as read.
    const isSeen = seen === 'written';
    const doubt = seen === 'crossed' ? CROSSED_TWICE : UNSEEN;
    if (!isSeen) why = why === undefined ? doubt : `${why}; ${doubt}`;
    if (seen === 'crossed') state = 'overwritten';
    // Of a file that nobody can read now, a later look says what became of it.
    if (seen === 'unseen') journal.letGo(id);
    else journal.end(id, state);
    if (plan.undoes !== undefined && isSeen && state === 'settled') journal.undone(plan.undoes, id);
    const answer: JsonObject = {
      ...{ editId: id, state: state === 'settled' ? (isCopy ? 'copy' : 'done') : state },
      ...{ path: nameOf(at), tag: plan.tag },
      ...(why === undefined ? {} : { why }),
      // The owner is told once in a conversation why such files come as a copy.
      ...(why === undefined || why === '' || !isCopy || journal.hasCopyLike(at.real, ctx.threadId, id)
        ? {}
        : { first: true }),
      ...(plan.lines.length === 0 ? {} : { diff: shown(plan) }),
      ...plan.told,
    };
    const { tag, labels, origin, pictures } = plan;
    return { answer, path: at.real, tag, labels, origin, pictures, seen };
  }

  /** Writes the new bytes. In a folder of the owner through the keeper alone. */
  async #put(plan: Plan, at: Resolved, ctx: ToolContext): Promise<Seen> {
    const p = this.#p.files();
    const { next, tag, old, labels } = plan;
    if (at.inWorkspace !== undefined) {
      const origin = plan.origin === 'untrusted' ? 'untrusted' : 'agent';
      p.workspaces.note(ctx.runId, { relPath: at.inWorkspace, sha256: tag, origin, labels });
      requireGoing(ctx);
      await replaceFile(at.real, next, { old: old?.sha256 ?? null, folders: true });
      return 'written';
    }
    const { real: path, folderId = '' } = at;
    if (isFromOutside(labels)) p.outside.note([{ path, folderId, sha256: tag }]);
    const hold = holdOf(p, [at], ctx);
    const mayGo = (): void => {
      requireGoing(ctx);
      requireOpen(hold);
    };
    const change = { runId: ctx.runId, folderId, path, old, next, mayGo };
    try {
      mayGo();
      // Without room for the version before, only a new file is written, and the owner has said yes to it.
      if (!plan.keeps) {
        if (old !== null || at.hostChoice)
          throw new XinuError('conflict', 'There is no room for Undo. Nothing was written.');
        await p.kept.write(change);
        return 'written';
      }
      return await p.kept.replace({ ...change, ...(old === null ? {} : { looksTwice: true }) });
    } finally {
      hold.release();
    }
  }

  tidy(): Promise<void> {
    // One that is still wanted is worked out again.
    this.#plans.clear();
    return this.#p.journal.tidy(this.#digestAt);
  }
}

/** The pictures of places in it are for the owner, and whoever builds a file has none to show them to. */
const built = ({ made, tag, answer }: Written): Built => ({
  ...{ bytes: made, sha256: tag },
  told: Object.fromEntries(
    Object.entries(answer).filter(([key]) => key !== 'pictures' && key !== 'isUnsure'),
  ),
});

const signsOf = ({ signs }: { signs?: true }): { signs?: true } => (signs === true ? { signs } : {});
const codeOf = (ask: EditAsk): ByCode | undefined => (ask.op === 'cells' ? ask.byCode : undefined);

/** Whether the new file hands something on, or takes something in, as soon as somebody opens it. */
export const reachesOut = (told: JsonObject): boolean =>
  told['sends'] !== undefined || told['leadsOut'] !== undefined;

const notKept = (): XinuError =>
  new XinuError('not_found', 'the version before this edit is not kept any more');
const notThere = (): XinuError => new XinuError('not_found', 'this file is not kept any more. Make it again');
const changedSince = (): XinuError =>
  new XinuError('conflict', 'the file has changed since it was read. Read it again; nothing was changed');
/** What other code of the daemon hands over comes without a word on who has written it. */
type MaybeKnown = Partial<Pick<DocFile, 'knownOf'>> & { name?: string };
/**
 * Why a file was not read or not changed. The words can name what stands in it, as the sheets that there are, so they
 * come with what is known of the file. Of one whose bytes nobody has seen there is nothing to name.
 */
export async function quoting(
  { fault, tag }: Unread,
  files: Readonly<Record<string, MaybeKnown | undefined>>,
): Promise<XinuError> {
  const { code, message } = fault;
  const details = code === 'unsupported' ? { notYet: message === LOCKED ? 'locked' : 'change' } : undefined;
  const e = new XinuError(code, message, details);
  const all = Object.values(files).filter((f) => f !== undefined);
  if (tag === '' || all.length === 0) return e;
  const known = await Promise.all(all.flatMap((f) => f.knownOf?.(tag) ?? []));
  // Nobody has said whose words are in one of them.
  if (known.length < all.length) return new Quoted(e);
  // Words out of a file that only a bot has written are its own.
  return known.every((k) => k.origin !== 'untrusted' && !k.labels.untrusted && !k.labels.private)
    ? e
    : new Quoted(e, joined(known.map((k) => k.labels)));
}
/** The words of a file that was not read, and of one that was, for whoever has asked. */
export function told(e: unknown): never {
  const fault = e instanceof Unread ? e.fault : e;
  if (!(fault instanceof DocFault)) throw e;
  const { code, message } = fault;
  if (code !== 'unsupported') throw new XinuError(code, message);
  // A row of the tool, so that the owner hears why (L87).
  throw new XinuError(code, message, { notYet: message === LOCKED ? 'locked' : 'change' });
}

function changeOf(ask: Exclude<EditAsk, { op: 'make' | 'undo' | 'given' }>, isUntrusted: boolean): Change {
  switch (ask.op) {
    case 'cells': {
      const { changes, separator, onSigned } = ask;
      return {
        op: 'cells',
        changes,
        ...(onSigned === undefined ? {} : { onSigned }),
        ...signsOf(ask),
        // The tool lets only a text begin like a formula (`typedValue`).
        formulasAsText:
          isUntrusted || (codeOf(ask) === undefined && changes.flatMap(valuesOf).some(beginsAsFormula)),
        ...(separator === undefined ? {} : { separator }),
      };
    }
    case 'text':
      return {
        ...{ op: 'text', change: ask.change, isUntracked: ask.isUntracked, ...signsOf(ask) },
        ...(ask.onSigned === undefined ? {} : { onSigned: ask.onSigned }),
      };
    case 'fill':
      return {
        ...{ op: 'fill', fields: ask.fields, ...signsOf(ask) },
        ...(ask.signature === undefined ? {} : { picture: ask.signature.field }),
        ...(ask.onSigned === undefined ? {} : { onSigned: ask.onSigned }),
      };
    case 'pages': {
      const { keep, add, onSigned } = ask;
      return {
        op: 'pages',
        ...(onSigned === undefined ? {} : { onSigned }),
        ...(keep === undefined ? {} : { keep }),
        ...(add === undefined ? {} : { add: add.pages }),
      };
    }
  }
}

/** Every text that a change brings into a file, to look for an address in it. */
export function textsIn(ask: EditAsk): string[] {
  const all: string[] = [];
  const walk = (v: unknown): void => {
    if (typeof v === 'string') all.push(v);
    else if (typeof v === 'object' && v !== null) Object.values(v).forEach(walk);
  };
  if (ask.op === 'cells') walk(ask.changes.map(valuesOf));
  else if (ask.op === 'text')
    walk('fill' in ask.change ? ask.change.fill : ask.change.edits.map((e) => e.replace));
  else if (ask.op === 'fill') walk(ask.fields);
  else if (ask.op === 'make') walk(ask.file);
  return all;
}

const linesOf = (v: Json | undefined): DiffLine[] =>
  (Array.isArray(v) ? (v as unknown as (DiffLine | FilledField)[]) : []).map((l) =>
    'name' in l
      ? {
          ...{ sheet: 'form', ref: l.name, before: l.before, after: l.after },
          ...(l.beside === undefined ? {} : { row: l.beside }),
        }
      : l,
  );
/** What a change says of itself, for whoever is asked and for the model. */
function toldOf(answer: JsonObject): Pick<Plan, 'lines' | 'told'> {
  const {
    diff,
    fields,
    counts,
    stale,
    notUpdated,
    sends,
    leadsOut,
    asText,
    notFound,
    left,
    notes,
    takenOut,
  } = answer;
  return {
    lines: linesOf(diff ?? fields),
    told: filled({ counts, notUpdated, stale, sends, leadsOut, asText, notFound, left, notes, takenOut }),
  };
}
/** Without what says nothing. */
const filled = (o: Record<string, Json | undefined>): JsonObject =>
  Object.fromEntries(
    Object.entries(o).filter(
      (e): e is [string, Json] => e[1] !== undefined && !(Array.isArray(e[1]) && e[1].length === 0),
    ),
  );
/** Lines that a model reads back. The counts say how many there are. */
const MOST_SHOWN = 40;
/** Rows that went stand first, and each of them is shown: under full access nobody has seen them before (rule 15b). */
function shown({ lines, told }: Pick<Plan, 'lines' | 'told'>): Json {
  const { removed = 0 } = (told['counts'] ?? {}) as { removed?: number };
  return lines.slice(0, Math.max(MOST_SHOWN, removed)) as unknown as Json;
}

const isThere = (real: string): boolean => lstatSync(real, { throwIfNoEntry: false }) !== undefined;
/** What stands at the place of an edit: its digest, null for nothing, and undefined when nobody can say it. */
async function digestAt({ path }: { path: string }): Promise<string | null | undefined> {
  if (path === '') return undefined;
  try {
    if (statSync(dirname(path), { throwIfNoEntry: false }) === undefined) return undefined;
    return (await present(path))?.sha256 ?? null;
  } catch {
    return undefined;
  }
}

/** The file that an office app leaves beside one that it has open. */
function lockBeside(real: string): string | null {
  const [folder, name] = [dirname(real), basename(real)];
  const locks = [`~$${name}`, `~$${name.slice(2)}`, `.~lock.${name}#`];
  return locks.find((lock) => isThere(join(folder, lock))) ?? null;
}

function firstBytes(text: string, most: number): string {
  let out = '';
  for (const letter of text) {
    if (Buffer.byteLength(out) + Buffer.byteLength(letter) > most) break;
    out += letter;
  }
  return out;
}
