import type { Json, JsonObject, Labels } from '@xinu/proto';
import { notSwitched } from '../../connections/files/drives.ts';
import { isInExcel } from '../../connections/files/excel.ts';
import { Lost } from '../../connections/files/line.ts';
import { writtenBy } from '../../connections/files/steps.ts';
import type { CloudAccount, CloudFiles, WhoCanOpen } from '../../connections/files/types.ts';
import type { NamedFile } from '../../connections/files/which.ts';
import { defineFaultPoints, faultAt } from '../../engine/fault.ts';
import { XinuError } from '../../errors.ts';
import type { StoreAccess } from '../../policy/facts.ts';
import type { Clock } from '../../ports.ts';
import type { Store } from '../../store/index.ts';
import { sha256 } from '../../tools/files/hash.ts';
import { type FileParts, joined } from '../../tools/files/parts.ts';
import { addsOnlyGiven } from '../../tools/files/given-addresses.ts';
import { isFromOutside } from '../../tools/labels.ts';
import { requireGoing } from '../../tools/limits.ts';
import type { ToolContext } from '../../tools/types.ts';
import { type Changed, type DocumentEditor, reachesOut, told as toldOf } from '../editor.ts';
import type { CellChange, LocalChange } from '../edits.ts';
import type { EditJournal, OnlineEdit } from '../journal.ts';
import type { ParserProcess } from '../parser-process.ts';
import {
  AS_ASKED,
  IS_SIGNED,
  type OnlineChange,
  type OnlineEditAsk,
  changeOf,
  extraIn,
  textsOf,
  whyNot,
} from './asks.ts';
import { Beside, type Copied, type PlannedCopy } from './beside.ts';
import { type OnlineFile, type Snapshots, contentOf } from './source.ts';
import type { Looked, OnlinePlan, Watched } from './steps.ts';
import { checkSteps } from './trusted.ts';
import { type Sight, untilSure, untilWritten } from './waiting.ts';
import type { OnlineAnswer, OnlineAsk } from './work.ts';

export type { OnlineEditAsk } from './asks.ts';

const POINTS = ['online_after_row', 'online_sent', 'online_before_end'] as const;
FAULT: defineFaultPoints('L45c', POINTS);

/** All that an edit would do in the file itself, worked out on it as it is now. Nothing has gone out. */
export interface PlannedInPlace {
  file: OnlineFile;
  plan: OnlinePlan;
  who: WhoCanOpen;
  /** Of what has to be the same when it goes out as when it was allowed. */
  guard: string;
  /** Every address that it brings was given by the owner or read in this conversation. */
  isPlain: boolean;
  labels: Labels;
  undoes?: string;
}
export type OnlinePlanned = PlannedInPlace | PlannedCopy;
/** `path`: `account/file`. `tag`: of what was read there afterwards. */
export type OnlineEdited = Copied;

export interface OnlineParts {
  cloud: () => CloudFiles | null;
  files: () => FileParts;
  store: () => Store;
  documents: DocumentEditor;
  parser: ParserProcess;
  journal: EditJournal;
  seen: Snapshots;
  clock: Clock;
  /** The end of the daemon: whoever looks after a lost answer stops then. */
  stopping: AbortSignal;
  /** Hears of an account of which nobody knows yet whether Excel for the web changes its workbooks as it is told. */
  wantsProof: (account: CloudAccount) => void;
}

const HISTORY = 'The history of versions at the service has the file as it was';
const CHANGED = 'the file has changed since it was read';

/** Changes files where they are, by an account that the owner has allowed to edit (L45c, rules 28 to 34). */
export class OnlineEditor {
  readonly #p: OnlineParts;
  readonly #beside: Beside;
  constructor(p: OnlineParts) {
    this.#p = p;
    this.#beside = new Beside(p);
  }

  /** Whether an edit that shall be taken back was one at a service. */
  has(editId: string, threadId: string): boolean {
    return this.#p.journal.read(editId, threadId)?.online != null;
  }

  /** Who can open the file of a target, asked at the service afresh. */
  async access({ account, space, fileId, name }: JsonObject): Promise<StoreAccess> {
    if (typeof account !== 'string' || typeof space !== 'string' || typeof fileId !== 'string')
      throw new XinuError('invalid_argument', 'it names no file');
    const access = await this.#cloud().access({ id: account, space }, fileId, this.#p.stopping);
    return { ref: typeof name === 'string' ? name : fileId, access, version: access };
  }

  async plan(ask: OnlineEditAsk, ctx: ToolContext): Promise<OnlinePlanned> {
    return this.#make(ask, ctx).catch(told);
  }

  async run(ask: OnlineEditAsk, ctx: ToolContext): Promise<OnlineEdited> {
    const allowed = ctx.approved?.target;
    if (allowed === undefined) throw new XinuError('policy_blocked', 'this change was not allowed');
    const planned = await this.plan(ask, ctx);
    requireSame(planned, allowed);
    return 'copy' in planned ? this.#copy(planned, ctx) : this.#inPlace(planned, ctx);
  }

  async #copy(planned: PlannedCopy, ctx: ToolContext): Promise<OnlineEdited> {
    const cloud = this.#cloud();
    const done = await this.#beside.run(cloud, planned, ctx);
    const { account, file } = planned.file;
    if (isInExcel(file) && cloud.proofOf(account) === 'none') this.#p.wantsProof(account);
    return done;
  }

  async #inPlace(planned: PlannedInPlace, ctx: ToolContext): Promise<OnlineEdited> {
    const { file, plan, labels, undoes } = planned;
    const { journal } = this.#p;
    const { account, fileId } = file.online;
    const id = journal.stage(
      {
        ...{ threadId: ctx.threadId, runId: ctx.runId, actionId: ctx.key ?? null, kind: 'in_place' },
        ...{ path: `online:${account}/${fileId}`, beforeTag: file.tag, afterTag: planned.guard },
        ...{ ownFlag: false, isAltered: true, diff: plan.diff as unknown as Json[], labels },
        online: {
          ...{ account, space: ctx.space, fileId, name: file.name, sentAt: null },
          ...{ watched: plan.watched, canUndo: plan.canUndo },
          ...(undoes === undefined ? {} : { undoes }),
        },
      },
      null,
    );
    FAULT: await faultAt('online_after_row');
    try {
      await this.#cloud().change(file.account, file.file, {
        ...{ steps: plan.steps, runId: ctx.runId, signal: ctx.signal },
        ...(plan.book === undefined ? {} : { book: plan.book }),
        mayGo: () => {
          requireGoing(ctx);
          journal.sent(id);
        },
      });
    } catch (e) {
      if (e instanceof Lost) return await this.#afterLost(id, planned, ctx);
      journal.drop(id);
      throw e;
    }
    FAULT: await faultAt('online_sent');
    // It is there, whatever becomes of the look. The answer says when nobody has seen it.
    const look = (): Promise<Seen> => this.#look(file.account, fileId, plan.watched, ctx);
    const now = await (plan.book === undefined
      ? look().catch(() => null)
      : untilWritten(this.#p.clock, ctx.signal, look, isThere));
    return this.#told(id, planned, now);
  }

  /** What became of an action after a stop: the file itself says it. Null for one that was none of a file online. */
  async outcome(actionId: string): Promise<'applied' | 'not_applied' | 'unknown' | null> {
    const { journal, stopping } = this.#p;
    const row = journal.ofAction(actionId);
    if (row?.online == null) return null;
    if (row.state !== 'staged') return 'applied';
    const { online } = row;
    if (online.made !== undefined) return this.#beside.outcome(this.#cloud(), { ...row, online }, stopping);
    if (online.sentAt !== null) {
      const now = await this.#wait(online, online.sentAt, { runId: row.runId, signal: stopping });
      if (now === null) return 'unknown';
      if (now !== 'never') {
        this.#end(row.id, online, now.what.looked);
        return 'applied';
      }
    }
    journal.drop(row.id);
    return 'not_applied';
  }

  #cloud(): CloudFiles {
    const cloud = this.#p.cloud();
    if (cloud === null)
      throw new XinuError(
        'unsupported',
        'files of Google Drive and OneDrive cannot be changed while accounts are off',
        { notYet: 'accounts' },
      );
    return cloud;
  }

  async #make(ask: OnlineEditAsk, ctx: ToolContext): Promise<OnlinePlanned> {
    const cloud = this.#cloud();
    const { signal, threadId } = ctx;
    const back = ask.op === 'undo' ? this.#toUndo(ask.editId, threadId) : null;
    const at = await cloud.locate(ctx.space, 'given' in ask ? ask.given : (back?.named ?? NOWHERE), signal);
    if (!cloud.mayWrite(at.account)) throw notSwitched();
    const file = await contentOf(cloud, at.account, at.file, ctx);
    const context = this.#p.files().labels(threadId);
    const known = await file.knownOf(file.tag);
    // An answer names what stands in the file, so the conversation must have it already.
    if (!context.private || !context.untrusted || (isFromOutside(known.labels) && !isFromOutside(context)))
      throw new XinuError('conflict', 'read the file first in this conversation. Nothing was changed');
    const got =
      ask.op === 'undo'
        ? { plan: await this.#backIn(file, back?.watched ?? [], signal) }
        : await this.#wayOf(ask, file, ctx);
    const { account, fileId } = file.online;
    const labels = joined([context, known.labels]);
    // Who can open it is asked last, so that as little time as can be lies between this and the answer to the owner.
    const who = (): Promise<WhoCanOpen> => cloud.access(at.account, fileId, signal);
    // Whoever has rows taken out or moved sees which ones before it happens (rule 15b).
    const isArranged = ask.op === 'online' && ask.changes.some((c) => c.op === 'arrange');
    if ('copy' in got) {
      const { copy, why } = got;
      const name = await this.#beside.nameFor(cloud, file, ctx.approved?.target['newName'], signal);
      const isPlain = !isArranged && !reachesOut(copy.told) && (await this.#isPlain(textsOf(ask), threadId));
      return {
        ...{
          file,
          why,
          labels,
          isPlain,
          guard: guardOf([account, fileId, 'copy', file.tag, copy.tag, name]),
        },
        copy: { ...copy, name, mediaType: this.#beside.typeOf(file) },
        who: await who(),
      };
    }
    const { plan } = got;
    const written = writtenBy(plan.steps).map((h) => h.slice(2));
    return {
      ...{ file, plan, labels, guard: guardOf([account, fileId, ask.op, plan.guard]) },
      isPlain: ask.op === 'undo' || (!isArranged && (await this.#isPlain(written, threadId))),
      ...(ask.op === 'undo' ? { undoes: ask.editId } : {}),
      who: await who(),
    };
  }

  /** In the file itself where its service can do that, and as a changed copy everywhere else (rules 31 and 33). */
  async #wayOf(
    ask: OnlineChange,
    file: OnlineFile,
    ctx: ToolContext,
  ): Promise<{ plan: OnlinePlan } | { copy: Changed; why: string }> {
    const { signal } = ctx;
    const cloud = this.#cloud();
    const isInPlace = cloud.isInPlace(file.account, file.file);
    const changes: CellChange[] = ask.op === 'online' ? ask.changes : [];
    const isCopy = ask.op !== 'online' || ask.isCopy === true;
    const inPlace = async (): Promise<{ plan: OnlinePlan }> => {
      const got = await this.#ask(file, this.#baseOf(ask.baseTag, file), { do: 'plan', changes }, signal);
      return { plan: planIn(got, { do: 'plan', changes }) };
    };
    if (file.file.nativeSheet) {
      const extra = extraIn(ask);
      if (extra !== null)
        throw new XinuError(
          'invalid_argument',
          `a sheet of Google is changed in its place alone, so leave out "${extra}"`,
        );
      return inPlace();
    }
    const local = changes.filter((c): c is LocalChange => c.op !== 'structure');
    if (local.length < changes.length) {
      if (isInPlace && !isCopy) return inPlace();
      throw new XinuError(
        'unsupported',
        'empty rows are put in, and rows deleted by their number, only in a sheet of Google, or in a workbook that Excel for the web can change where it is. In this file, use append with after, or arrange',
      );
    }
    const base = isInPlace && !isCopy ? this.#baseOf(ask.baseTag, file) : null;
    // The copy is made in any case: with it the change is checked as that of a file here is, and a signature is found.
    const change = changeOf(ask, local, this.#p.files().labels(ctx.threadId).untrusted);
    const copy = await this.#p.documents.changed(base ?? file, change, ctx, ask.baseTag);
    if (!isInPlace) return { copy, why: whyNot(file, cloud.proofOf(file.account)) };
    if (isCopy) return { copy, why: AS_ASKED };
    if (copy.isSigned && base === null) return { copy, why: IS_SIGNED };
    const got = await this.#ask(file, base, { do: 'plan', changes }, signal);
    if (!('beside' in got)) return { plan: planIn(got, { do: 'plan', changes }) };
    // A copy of what the file was would lose what somebody has written since.
    if (base !== null) throw new XinuError('conflict', `${CHANGED}. Read it again; nothing was changed`);
    return { copy, why: `it was not changed in its place: ${got.beside}` };
  }

  /** The file as the bot has read it, or null when that is how it still is. */
  #baseOf(baseTag: string, file: OnlineFile): OnlineFile | null {
    if (baseTag === file.tag) return null;
    const base = this.#p.seen.get(file.online, baseTag);
    if (base !== null) return base;
    throw new XinuError(
      'conflict',
      `${CHANGED}, and what was read is not known any more. Read it again; nothing was changed`,
    );
  }

  #toUndo(editId: string, threadId: string): { named: NamedFile; watched: Watched[] } {
    const row = this.#p.journal.read(editId, threadId);
    if (row?.online == null) throw new XinuError('not_found', 'there is no such edit in this conversation');
    const { online, state } = row;
    if (online.made !== undefined)
      throw new XinuError(
        'invalid_argument',
        `this edit made the file ${online.made.name} and left every other one as it was, so there is nothing to put back`,
      );
    if (state === 'undone') throw new XinuError('conflict', 'this edit is undone already');
    if (online.sentAt === null) throw new XinuError('conflict', 'this edit was never carried out');
    if (!online.canUndo)
      throw new XinuError('unsupported', `this edit cannot be taken back here. ${HISTORY}`, {
        notYet: 'history',
      });
    const { account, fileId, watched } = online;
    return { named: { account, fileId }, watched };
  }
  async #backIn(file: OnlineFile, watched: Watched[], signal: AbortSignal): Promise<OnlinePlan> {
    if (!this.#cloud().isInPlace(file.account, file.file))
      throw new XinuError('unsupported', `this file cannot be changed in its place now. ${HISTORY}`, {
        notYet: 'history',
      });
    const ask = { do: 'back', watched } as const;
    return planIn(await this.#ask(file, null, ask, signal), ask);
  }

  /** Words of the owner can hide in an address that somebody else made the bot put together. */
  async #isPlain(texts: readonly string[], threadId: string): Promise<boolean> {
    const given = await this.#p.files().addresses(threadId);
    return texts.every((text) => addsOnlyGiven('', text, { given, isTable: false }));
  }

  async #ask(
    now: OnlineFile,
    base: OnlineFile | null,
    ask: OnlineAsk,
    signal: AbortSignal,
  ): Promise<OnlineAnswer> {
    const files = { input: now, ...(base === null ? {} : { other: base }) };
    const { answer } = await this.#p.parser.work(files, { work: { is: 'online', ask }, signal });
    return answer as unknown as OnlineAnswer;
  }

  /** Reads the file again and says of everything that an edit has left whether it is there. */
  async #look(
    account: CloudAccount,
    fileId: string,
    watched: Watched[],
    ctx: { runId: string; signal: AbortSignal },
  ): Promise<Seen> {
    const cloud = this.#cloud();
    const at = await cloud.locate(account.space, { account: account.id, fileId }, ctx.signal);
    const file = await contentOf(cloud, at.account, at.file, ctx);
    const got = await this.#ask(file, null, { do: 'look', watched }, ctx.signal);
    if (!('looked' in got) || got.looked.length !== watched.length)
      throw new XinuError('tool_failed', 'nobody has looked at it');
    this.#p.seen.put(file);
    return { file, looked: got.looked };
  }

  #wait(
    e: Pick<OnlineEdit, 'account' | 'space' | 'fileId' | 'watched'>,
    sentAt: number,
    ctx: { runId: string; signal: AbortSignal },
  ): Promise<{ what: Seen } | 'never' | null> {
    return untilSure(this.#p.clock, sentAt, ctx.signal, async (): Promise<Sight<Seen>> => {
      const now = await this.#look({ id: e.account, space: e.space }, e.fileId, e.watched, ctx);
      if (now.looked.some((l) => l.state === 'after')) return { there: true, what: now };
      return now.looked.every((l) => l.state === 'before') ? { there: false } : null;
    });
  }

  async #afterLost(id: string, planned: PlannedInPlace, ctx: ToolContext): Promise<OnlineEdited> {
    const { journal } = this.#p;
    const online = journal.read(id, ctx.threadId)?.online;
    const now = online?.sentAt == null ? null : await this.#wait(online, online.sentAt, ctx);
    if (now === null) {
      journal.letGo(id);
      throw new Lost();
    }
    if (now !== 'never') return this.#told(id, planned, now.what);
    journal.drop(id);
    throw new XinuError(
      'tool_failed',
      'the service did not answer, and the sheet holds what it held before: nothing was changed. It can be tried again',
    );
  }

  #end(id: string, online: Pick<OnlineEdit, 'undoes'>, looked: readonly Looked[]): string[] {
    const notWritten = looked.filter((l) => l.state !== 'after').map((l) => l.name);
    this.#p.journal.seen(id, notWritten);
    if (online.undoes !== undefined) this.#p.journal.undone(online.undoes, id);
    return notWritten;
  }

  /** `now` is null when it was written and could not be read again. */
  async #told(id: string, planned: PlannedInPlace, now: Seen | null): Promise<OnlineEdited> {
    FAULT: await faultAt('online_before_end');
    const { file, plan, undoes } = planned;
    const notWritten = this.#end(id, undoes === undefined ? {} : { undoes }, now?.looked ?? []);
    const why = now === null ? NOT_READ : notWritten.length === 0 ? null : plan.book ? NOT_YET : WRITTEN_OVER;
    const { cells } = plan.counts;
    const answer: JsonObject = {
      ...{ editId: id, state: why === null ? 'done' : 'partial', name: file.name, ...file.online },
      ...(now === null ? {} : { tag: now.file.tag }),
      ...(why === null ? {} : { why }),
      ...(notWritten.length === 0 ? {} : { notWritten: notWritten.slice(0, MOST_NAMED) }),
      counts: { cells },
      diff: plan.diff.slice(0, MOST_SHOWN) as unknown as Json,
      ...filled({ stale: plan.stale, sends: plan.sends, asText: plan.asText, notes: plan.notes }),
      ...(plan.canUndo ? {} : { undo: HISTORY }),
    };
    return {
      ...{ answer, path: `${file.online.account}/${file.online.fileId}`, labels: planned.labels },
      ...{ tag: now?.file.tag ?? planned.guard, isSeen: why === null },
    };
  }
}
const NOWHERE: NamedFile = { fileId: '' };
interface Seen {
  file: OnlineFile;
  looked: Looked[];
}
const isThere = ({ looked }: Seen): boolean => looked.every((l) => l.state === 'after');
const NOT_READ =
  'the service has taken it, but the file could not be read again, so nobody has seen that it is there';
const WRITTEN_OVER =
  'somebody has changed these places right after the edit, so they hold something else now';
const NOT_YET =
  'the service has taken it, but these places do not show it. Excel may write it into the file a little later, only a part of it was taken, or somebody has changed them. Read the file again before you say what it holds';
/** Lines and names that a model reads back. The counts say how many there are. */
const [MOST_SHOWN, MOST_NAMED] = [40, 50];
const filled = (o: Record<string, string[]>): JsonObject =>
  Object.fromEntries(Object.entries(o).filter(([, all]) => all.length > 0));
const guardOf = (what: Json): string => sha256(Buffer.from(JSON.stringify(what)));

/** The plan in an answer, once its steps are those that were asked for. */
function planIn(got: OnlineAnswer, ask: Exclude<OnlineAsk, { do: 'look' }>): OnlinePlan {
  if (!('plan' in got)) throw new XinuError('tool_failed', 'no plan came of it');
  const { plan } = got;
  return { ...plan, sends: [...new Set([...plan.sends, ...checkSteps(plan, ask)])] };
}

/** Whether nothing is lost for good. What an undo takes away is only what the edit had written itself. */
export const keepsEarlier = (planned: OnlinePlanned): boolean =>
  'copy' in planned || planned.plan.canUndo || planned.undoes !== undefined;

/** What was allowed, and nothing that has become of it since. */
function requireSame(planned: OnlinePlanned, allowed: JsonObject): void {
  const { file, guard, who, isPlain } = planned;
  const { account, fileId } = file.online;
  if (allowed['account'] !== account || allowed['fileId'] !== fileId || allowed['change'] !== guard)
    throw new XinuError(
      'conflict',
      'the file is not what it was when this was allowed. Read it again; nothing was changed',
    );
  if (who !== 'only_owner' && who !== allowed['access'])
    throw new XinuError(
      'conflict',
      'other people can open the file now who could not when this was allowed. Nothing was changed',
    );
  if ((allowed['keepsEarlier'] === true && !keepsEarlier(planned)) || (allowed['plain'] === true && !isPlain))
    throw new XinuError(
      'conflict',
      'it was allowed because it can be taken back, which does not hold any more. Try again; nothing was changed',
    );
}

/** The words of a file that was not read, or cannot be changed so, for whoever has asked. */
function told(e: unknown): never {
  if (!(e instanceof XinuError) || e.code !== 'unsupported' || e.details?.['notYet'] !== undefined)
    return toldOf(e);
  // A row of the tool, so that the owner hears why (L87).
  throw new XinuError(e.code, e.message, { ...e.details, notYet: 'change' });
}
