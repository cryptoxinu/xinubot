import type { Json, JsonObject, Labels } from '@xinu/proto';
import { notSwitched } from '../../connections/files/drives.ts';
import { isInExcel } from '../../connections/files/excel.ts';
import { Later, Lost, Stale } from '../../connections/files/line.ts';
import { writtenBy } from '../../connections/files/steps.ts';
import { type CloudAccount, type CloudFiles, type WhoCanOpen, wider } from '../../connections/files/types.ts';
import type { NamedFile } from '../../connections/files/which.ts';
import { defineFaultPoints, faultAt } from '../../engine/fault.ts';
import type { LookedUp } from '../../engine/types.ts';
import { XinuError, withMore } from '../../errors.ts';
import type { StoreAccess } from '../../policy/facts.ts';
import type { Clock } from '../../ports.ts';
import type { Store } from '../../store/index.ts';
import { sha256 } from '../../tools/files/hash.ts';
import { type FileParts, joined } from '../../tools/files/parts.ts';
import { addsOnlyGiven } from '../../tools/files/given-addresses.ts';
import { isFromOutside } from '../../tools/labels.ts';
import { requireGoing } from '../../tools/limits.ts';
import type { ToolContext } from '../../tools/types.ts';
import { type Changed, type DocumentEditor, quoting, reachesOut, told as toldOf } from '../editor.ts';
import type { CellChange, LocalChange } from '../edits.ts';
import type { EditJournal, OnlineEdit } from '../journal.ts';
import { type ParserProcess, Unread } from '../parser-process.ts';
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
import type { Tried } from './half.ts';
import type { Known } from './look.ts';
import { type OnlineFile, type Snapshots, contentOf } from './source.ts';
import type { Strayed } from './expected.ts';
import type { Looked, OnlinePlan, Watched } from './steps.ts';
import { type Asked, checkSteps } from './trusted.ts';
import { type Sight, tellingWaits, untilSure, untilWritten } from './waiting.ts';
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
  /** Rows go or change places, so the owner is asked each time (rule 31). */
  isArranged: boolean;
  labels: Labels;
  undoes?: string;
}
export type OnlinePlanned = PlannedInPlace | PlannedCopy;
/** `path`: `account/file`. `tag`: of what was read there afterwards. `isPart`: not all of it is as it was to be. */
export type OnlineEdited = Copied & { isPart?: boolean };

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

  /** Who can open the file of a target, and the new one beside it, asked at the service afresh. */
  async access({ account, space, fileId, name, newName }: JsonObject): Promise<StoreAccess> {
    if (typeof account !== 'string' || typeof space !== 'string' || typeof fileId !== 'string')
      throw new XinuError('invalid_argument', 'it names no file');
    const [cloud, at, { stopping }] = [this.#cloud(), { id: account, space }, this.#p];
    const own = await cloud.access(at, fileId, stopping);
    const access =
      newName === undefined
        ? own
        : wider(own, await cloud.accessBeside(at, await cloud.meta(at, fileId, stopping), stopping));
    return { ref: typeof name === 'string' ? name : fileId, access, version: access };
  }

  async plan(ask: OnlineEditAsk, ctx: ToolContext): Promise<OnlinePlanned> {
    const { cloud, store } = this.#p;
    return tellingWaits(cloud(), ctx, store, () => this.#make(ask, ctx)).catch(told);
  }

  run(ask: OnlineEditAsk, ctx: ToolContext): Promise<OnlineEdited> {
    const { cloud, store } = this.#p;
    return tellingWaits(cloud(), ctx, store, () => this.#run(ask, ctx));
  }

  async #run(ask: OnlineEditAsk, ctx: ToolContext): Promise<OnlineEdited> {
    const allowed = ctx.approved?.target;
    if (allowed === undefined) throw new XinuError('policy_blocked', 'this change was not allowed');
    // What does not go out within seconds of the reading that it was planned on never does. It is planned anew, on the
    // sheet as it is by then, and only as long as that comes to the same edit (rule 34).
    for (let [stale, later] = [0, 0]; ;) {
      const planned = await this.plan(ask, ctx);
      requireSame(planned, allowed);
      if ('copy' in planned) return this.#copy(planned, ctx);
      try {
        return await this.#inPlace(planned, ctx);
      } catch (e) {
        const isAgain =
          e instanceof Stale ? ++stale < MOST_STALE : e instanceof Later && ++later < MOST_LATER;
        if (!isAgain) throw e;
      }
    }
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
    const { book } = plan;
    if (book === undefined) throw new XinuError('tool_failed', 'nobody knows on which rows this was planned');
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
        ...{ steps: plan.steps, book, runId: ctx.runId, signal: ctx.signal },
        mayGo: () => {
          requireGoing(ctx);
          journal.sent(id);
        },
      });
    } catch (e) {
      if (e instanceof Lost) return await this.#afterLost(id, planned, e, ctx);
      journal.drop(id);
      throw e;
    }
    FAULT: await faultAt('online_sent');
    // It is there, whatever becomes of the look. The answer says when nobody has seen it.
    // A workbook is written into its file some seconds later, so one that does not show the edit yet proves nothing.
    const sent = { planned, isDone: true, isSure: !isInExcel(file.file) };
    const look = (): Promise<Seen> => this.#look(file.account, fileId, plan.watched, ctx, sent);
    const now = await (isInExcel(file.file)
      ? untilWritten(this.#p.clock, ctx.signal, look, isThere)
      : look().catch(() => null));
    return this.#told(id, planned, now);
  }

  /** What became of an action after a stop: the file itself says it. Null for one that was none of a file online. */
  async outcome(actionId: string): Promise<LookedUp | null> {
    const { journal, stopping } = this.#p;
    const row = journal.ofAction(actionId);
    if (row?.online == null) return null;
    const { online } = row;
    if (row.state !== 'staged') return partOf(online.notWritten, online.isPart);
    if (online.made !== undefined) return this.#beside.outcome(this.#cloud(), { ...row, online }, stopping);
    if (online.sentAt !== null) {
      const now = await this.#wait(online, online.sentAt, { runId: row.runId, signal: stopping });
      if (now === null || (now === 'never' && online.isPart === true)) return 'unknown';
      if (now !== 'never') {
        const { notWritten, isPart } = this.#end(row.id, online, now.what);
        return partOf(notWritten, isPart);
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
    const byCode = ask.op === 'online' ? ask.byCode : undefined;
    const context = byCode?.labels ?? this.#p.files().labels(threadId);
    const known = await file.knownOf(file.tag);
    // An answer names what stands in the file, so the conversation must have it already. Code gives it to none.
    const isKnown =
      context.private && context.untrusted && (!isFromOutside(known.labels) || isFromOutside(context));
    if (byCode === undefined && !isKnown)
      throw new XinuError('conflict', 'read the file first in this conversation. Nothing was changed');
    const got =
      ask.op === 'undo'
        ? { plan: await this.#backIn(file, back?.watched ?? [], back?.tried, signal) }
        : await this.#wayOf(ask, file, ctx);
    const { account, fileId } = file.online;
    const labels = joined([context, known.labels]);
    // Who can open it is asked last, so that as little time as can be lies between this and the answer to the owner.
    const who = (): Promise<WhoCanOpen> => cloud.access(at.account, fileId, signal);
    // Whoever has rows taken out or moved sees which ones before it happens (rule 15b).
    const isArranged =
      ask.op === 'online' ? ask.changes.some(takesOrMoves) : 'plan' in got && isAsked(got.plan, back);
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
        who: wider(await who(), await cloud.accessBeside(at.account, file.file, signal)),
      };
    }
    const { plan } = got;
    const written = writtenBy(plan.steps).map((h) => h.slice(2));
    return {
      ...{ file, plan, labels, isArranged, guard: guardOf([account, fileId, ask.op, plan.guard]) },
      isPlain: !isArranged && (ask.op === 'undo' || (await this.#isPlain(written, threadId))),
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
      return {
        plan: planIn(
          got,
          { do: 'plan', changes },
          { isSame: ask.baseTag === file.tag, isExcel: isInExcel(file.file) },
        ),
      };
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
    if (!('beside' in got)) {
      const plan = planIn(got, { do: 'plan', changes }, { isSame: base === null, isExcel: true });
      // The copy was read by whoever knows the names and the links of a workbook, too.
      return { plan: { ...plan, sends: [...new Set([...plan.sends, ...waysOut(copy.told)])] } };
    }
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

  #toUndo(editId: string, threadId: string): ToUndo {
    const row = this.#p.journal.read(editId, threadId);
    if (row?.online == null) throw new XinuError('not_found', 'there is no such edit in this conversation');
    const { online, state } = row;
    if (online.made !== undefined)
      throw new XinuError(
        'invalid_argument',
        'this edit made a new file and left every other one as it was, so there is nothing to put back',
      );
    if (state === 'undone') throw new XinuError('conflict', 'this edit is undone already');
    if (online.sentAt === null) throw new XinuError('conflict', 'this edit was never carried out');
    if (!online.canUndo)
      throw new XinuError('unsupported', `this edit cannot be taken back here. ${HISTORY}`, {
        notYet: 'history',
      });
    const { account, fileId, watched, undoes } = online;
    // Of an edit whose end nobody has seen it is not known either whether there is anything to take back.
    const tried =
      this.#p.journal.triedToUndo(editId, threadId) ?? (state === 'staged' ? 'unknown' : undefined);
    return { named: { account, fileId }, watched, tried, isUndo: undoes !== undefined };
  }
  async #backIn(
    file: OnlineFile,
    watched: Watched[],
    tried: Tried | undefined,
    signal: AbortSignal,
  ): Promise<OnlinePlan> {
    if (!this.#cloud().isInPlace(file.account, file.file))
      throw new XinuError('unsupported', `this file cannot be changed in its place now. ${HISTORY}`, {
        notYet: 'history',
      });
    const ask = { do: 'back', watched, ...(tried === undefined ? {} : { tried }) } as const;
    return planIn(await this.#ask(file, null, ask, signal), ask, {
      isSame: false,
      isExcel: isInExcel(file.file),
    });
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
    const { answer } = await this.#p.parser
      .work(files, { work: { is: 'online', ask }, signal })
      .catch(async (e: unknown) => {
        throw e instanceof Unread ? await quoting(e, files) : e;
      });
    return answer as unknown as OnlineAnswer;
  }

  /** Reads the file again and says of everything that an edit has left whether it is there. */
  async #look(
    account: CloudAccount,
    fileId: string,
    watched: Watched[],
    ctx: { runId: string; signal: AbortSignal },
    sent?: Sent,
  ): Promise<Seen> {
    const cloud = this.#cloud();
    const at = await cloud.locate(account.space, { account: account.id, fileId }, ctx.signal);
    const file = await contentOf(cloud, at.account, at.file, ctx);
    // Beside what the edit has left, all else of the sheet is held against what it was (rule 32).
    const ask: OnlineAsk = {
      ...{ do: 'look', watched },
      ...(sent === undefined
        ? {}
        : { sent: { steps: sent.planned.plan.steps, isDone: sent.isDone, isSure: sent.isSure } }),
    };
    const got = await this.#ask(file, sent?.planned.file ?? null, ask, ctx.signal);
    if (!('looked' in got) || got.looked.length !== watched.length)
      throw new XinuError('tool_failed', 'nobody has looked at it');
    this.#p.seen.put(file);
    return { file, looked: got.looked, strayed: got.strayed ?? NOTHING };
  }

  #wait(
    e: Pick<OnlineEdit, 'account' | 'space' | 'fileId' | 'watched'>,
    sentAt: number,
    ctx: { runId: string; signal: AbortSignal },
    planned?: PlannedInPlace,
  ): Promise<{ what: Seen } | 'never' | null> {
    return untilSure(this.#p.clock, sentAt, ctx.signal, async (): Promise<Sight<Seen>> => {
      const sent = planned === undefined ? undefined : { planned, isDone: false, isSure: false };
      const now = await this.#look({ id: e.account, space: e.space }, e.fileId, e.watched, ctx, sent);
      if (isElsewhere(now) || now.looked.some((l) => l.state === 'after')) return { there: true, what: now };
      return now.looked.every((l) => l.state === 'before') ? { there: false } : null;
    });
  }

  async #afterLost(
    id: string,
    planned: PlannedInPlace,
    { isPart }: Lost,
    ctx: ToolContext,
  ): Promise<OnlineEdited> {
    const { journal } = this.#p;
    // A stop in the middle of the wait must not lose it.
    if (isPart) journal.inPart(id);
    const online = journal.read(id, ctx.threadId)?.online;
    const now = online?.sentAt == null ? null : await this.#wait(online, online.sentAt, ctx, planned);
    // The service has said that a part of it was done, so a sheet that does not show it proves nothing.
    if (now === null || (now === 'never' && isPart)) {
      journal.letGo(id);
      throw new Lost();
    }
    if (now !== 'never') return this.#told(id, planned, now.what, isPart);
    journal.drop(id);
    throw new XinuError(
      'tool_failed',
      'the service did not answer, and the sheet holds what it held before: nothing was changed. It can be tried again',
    );
  }

  /** `isPart`: the service has said that it did not do all of it. */
  #end(
    id: string,
    { undoes, isPart = false }: Pick<OnlineEdit, 'undoes' | 'isPart'>,
    now: Seen | null,
  ): { notWritten: string[]; isPart: boolean } {
    const { journal } = this.#p;
    const notWritten = (now?.looked ?? []).filter((l) => l.state !== 'after').map((l) => l.name);
    const isLess = isPart || (now !== null && (isElsewhere(now) || now.strayed.notKnown.length > 0));
    // What was hit is not in what is kept for undo.
    if (now !== null && hasLost(now)) journal.cannotUndo(id);
    if (isLess && !isPart) journal.inPart(id);
    journal.seen(id, notWritten);
    // An undo that was done in part, or that nobody has seen, can be asked for again.
    if (undoes !== undefined && now !== null && notWritten.length === 0 && !isLess)
      journal.undone(undoes, id);
    return { notWritten, isPart: isLess };
  }

  /** `now` is null when it was written and could not be read again. */
  async #told(id: string, planned: PlannedInPlace, now: Seen | null, isPart = false): Promise<OnlineEdited> {
    FAULT: await faultAt('online_before_end');
    const { file, plan, undoes } = planned;
    const end = this.#end(id, { isPart, ...(undoes === undefined ? {} : { undoes }) }, now);
    const { notWritten } = end;
    const strayed = now?.strayed ?? NOTHING;
    const isSome = notWritten.length > 0 && notWritten.length < plan.watched.length;
    const why = whyPart(now, { isLess: notWritten.length > 0, isPart, isExcel: isInExcel(file.file) });
    const canUndo = plan.canUndo && (now === null || !hasLost(now));
    const { cells } = plan.counts;
    const answer: JsonObject = {
      ...{ editId: id, state: why === null ? 'done' : 'partial', name: file.name, ...file.online },
      ...(now === null ? {} : { tag: now.file.tag }),
      ...(why === null ? {} : { why }),
      ...(notWritten.length === 0 ? {} : { notWritten: notWritten.slice(0, MOST_NAMED) }),
      ...(isSome ? { written: (now?.looked ?? []).flatMap(whenThere).slice(0, MOST_NAMED) } : {}),
      ...filled({ hit: strayed.hit, misplaced: strayed.misplaced, notKnown: strayed.notKnown }),
      counts: { cells },
      diff: plan.diff.slice(0, MOST_SHOWN) as unknown as Json,
      ...filled({ stale: plan.stale, sends: plan.sends, asText: plan.asText, notes: plan.notes }),
      ...(canUndo ? {} : { undo: HISTORY }),
    };
    return {
      ...{ answer, path: `${file.online.account}/${file.online.fileId}`, labels: planned.labels },
      ...{ tag: now?.file.tag ?? planned.guard, isSeen: why === null },
      isPart: end.isPart || notWritten.length > 0,
    };
  }
}
const partOf = (notWritten: readonly string[] = [], isPart = false): LookedUp =>
  notWritten.length === 0 && !isPart ? 'applied' : 'in_part';
/** `tried`: see `Tried`. `isUndo`: it has taken back another edit itself. */
interface ToUndo {
  named: NamedFile;
  watched: Watched[];
  tried: Tried | undefined;
  isUndo: boolean;
}
const NOWHERE: NamedFile = { fileId: '' };
interface Seen {
  file: OnlineFile;
  looked: Looked[];
  strayed: Strayed;
}
/** An edit that went out, and what the service has said of it. */
interface Sent extends Known {
  planned: PlannedInPlace;
}
const NOTHING: Strayed = { hit: [], misplaced: [], notKnown: [] };
/** Something has gone that no undo of this edit could bring back. */
const hasLost = ({ strayed: { hit, isRowLost } }: Seen): boolean => hit.length > 0 || isRowLost === true;
/** It has come, and into other rows than its own. */
const isElsewhere = ({ strayed: { hit, misplaced } }: Seen): boolean =>
  hit.length > 0 || misplaced.length > 0;
const isThere = (now: Seen): boolean => isElsewhere(now) || now.looked.every((l) => l.state === 'after');
const whenThere = ({ name, state }: Looked): string[] => (state === 'after' ? [name] : []);
/** So often one edit is planned anew when others change the same rows, and when the service is busy. */
const [MOST_STALE, MOST_LATER] = [3, 2];
/** Rows that go or get another place. */
const takesOrMoves = (c: CellChange): boolean =>
  c.op === 'arrange' || (c.op === 'structure' && c.kind === 'delete_rows');
/**
 * An undo asks like the edit where rows get another place, or where some go that the edit had not added itself: what an
 * undo has put back was there before any of it (rule 31).
 */
const isAsked = ({ steps, watched }: OnlinePlan, back: ToUndo | null): boolean =>
  watched.some((w) => w.is === 'sorted') || (back?.isUndo === true && steps.some((s) => s.step === 'delete'));
/** What a check of the changed copy says of formulas and links that lead outside. */
const waysOut = (told: JsonObject): string[] =>
  [told['sends'], told['leadsOut']].flatMap((all) =>
    Array.isArray(all) ? all.filter((x) => typeof x === 'string') : [],
  );
function whyPart(
  now: Seen | null,
  { isLess, isPart, isExcel }: { isLess: boolean; isPart: boolean; isExcel: boolean },
): string | null {
  if (now === null) return NOT_READ;
  const { hit, misplaced, notKnown } = now.strayed;
  if (hit.length > 0) return STRAYED;
  if (misplaced.length > 0) return MISPLACED;
  if (notKnown.length > 0) return NOT_KNOWN;
  if (!isLess) return isPart ? ONLY_PART : null;
  return isExcel ? NOT_YET : WRITTEN_OVER;
}
const STRAYED =
  'somebody put rows in or took rows out in the seconds in which it went out, so it came into other rows than those that it was meant for. `hit` names them with what they held. Tell the owner now which ones, and that the history of versions at the service has the file as it was; undo cannot bring this back';
const MISPLACED =
  'somebody put rows in or took rows out in the seconds in which it went out, so the new rows stand between others than they were meant for. `misplaced` names them. No value was lost by that. Tell the owner now, and look whether a formula or a balance beside them reads the right rows. Undo takes out only what this edit has put in';
const NOT_KNOWN =
  'the service has taken it, but the file is not what it was to become: somebody has changed its rows in the seconds in which it went out. Nobody can say here what became of what `notKnown` names. Read the file again, tell the owner, and that the history of versions at the service has the file as it was';
const ONLY_PART =
  'the service has said no to a part of it, and what was looked at does not show to which. Read the file again, compare it with what was asked for, and tell the owner that it may not be whole';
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
function planIn(got: OnlineAnswer, ask: Exclude<OnlineAsk, { do: 'look' }>, asked: Asked): OnlinePlan {
  if (!('plan' in got)) throw new XinuError('tool_failed', 'no plan came of it');
  const { plan } = got;
  return { ...plan, sends: [...new Set([...plan.sends, ...checkSteps(plan, ask, asked)])] };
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
  throw withMore(e, { notYet: 'change' });
}
