import type { Json, JsonObject, Labels } from '@xinu/proto';
import { notSwitched } from '../../connections/files/drives.ts';
import { isInExcel } from '../../connections/files/excel.ts';
import { Later, Lost, Stale } from '../../connections/files/line.ts';
import { type Step, writtenBy } from '../../connections/files/steps.ts';
import { type CloudAccount, type CloudFiles, type WhoCanOpen, wider } from '../../connections/files/types.ts';
import type { NamedFile } from '../../connections/files/which.ts';
import { defineFaultPoints, faultAt } from '../../engine/fault.ts';
import type { Action, LookedUp } from '../../engine/types.ts';
import { XinuError, withMore } from '../../errors.ts';
import type { StoreAccess } from '../../policy/facts.ts';
import type { Clock } from '../../ports.ts';
import type { Store } from '../../store/index.ts';
import { sha256 } from '../../tools/files/hash.ts';
import { type FileParts, joined } from '../../tools/files/parts.ts';
import { addsOnlyGiven } from '../../tools/files/given-addresses.ts';
import { isFromOutside } from '../../tools/labels.ts';
import { requireGoing, unlessStopped } from '../../tools/limits.ts';
import type { ToolContext } from '../../tools/types.ts';
import { type Changed, type DocumentEditor, quoting, reachesOut, told as toldOf } from '../editor.ts';
import type { CellChange, LocalChange } from '../edits.ts';
import { type EditJournal, type EditRow, type OnlineEdit, type OpenEdit, wasSeen } from '../journal.ts';
import { type ParserProcess, Unread } from '../parser-process.ts';
import { type Found, countsEachTime, repeatOf, whyNotAgain, whyNotBlindly } from './again.ts';
import { Alone, type AtService } from './alone.ts';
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
import { type End, endOf, strayedInto } from './ends.ts';
import type { Tried } from './half.ts';
import type { OnlineReads } from './reads.ts';
import { type Base, type OnlineFile, type OnlinePlace, type Snapshots, baseOf, contentOf } from './source.ts';
import type { Strayed } from './expected.ts';
import type { Looked, OnlinePlan, Watched } from './steps.ts';
import { type Asked, checkSteps } from './trusted.ts';
import { type Sight, tellingWaits, untilSure, untilWritten } from './waiting.ts';
import type { OnlineAnswer, OnlineAsk } from './work.ts';

export type { OnlineEditAsk } from './asks.ts';

const POINTS = [
  'online_after_row',
  'online_sent',
  'online_taken',
  'online_before_end',
  'online_ended',
] as const;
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
  /** The edits before it of which it does the same once more. */
  again: string[];
  /** The rows of a tracker whose values it writes. */
  records?: readonly string[];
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
  /** Which files each conversation has read, and as what. */
  reads: OnlineReads;
  seen: Snapshots;
  clock: Clock;
  /** The end of the daemon: whoever looks after a lost answer stops then. */
  stopping: AbortSignal;
  /** Hears of an account of which nobody knows yet whether Excel for the web changes its workbooks as it is told. */
  wantsProof: (account: CloudAccount) => void;
  /** Asks the engine to look once more what became of an action, and gives it as it stands then. */
  reconcile: (actionId: string) => Promise<Action>;
}

const HISTORY = 'The history of versions at the service has the file as it was';
const CHANGED = 'the file has changed since it was read';
const NOT_KNOWN_ANY_MORE = `${CHANGED}, and what was read is not known any more. Read it again; nothing was changed`;
const NEVER_CAME =
  'this edit was looked up now and never came, so the file holds what it held before this edit already';
const NOT_READ_YET = 'read the file first in this conversation. Nothing was changed';

/** Changes files where they are, by an account that the owner has allowed to edit (L45c, rules 28 to 34). */
export class OnlineEditor {
  readonly #p: OnlineParts;
  readonly #beside: Beside;
  /** From the last look before an edit to the first one after it, nothing else is done to that file. */
  readonly #alone = new Alone();
  constructor(p: OnlineParts) {
    this.#p = p;
    this.#beside = new Beside(p);
  }

  /** Whether an edit that shall be taken back was one at a service. */
  has(editId: string, threadId: string): boolean {
    return this.#p.journal.read(editId, threadId)?.online != null;
  }

  /** As for a file here (R-710). */
  isSignedUnasked(ask: OnlineEditAsk, ctx: Pick<ToolContext, 'runId'>): boolean {
    return ask.op !== 'undo' && this.#p.documents.isSignedUnasked(ask, ctx);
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
    return tellingWaits(cloud(), ctx, store, async () => {
      const at = await this.#locate(ask, ctx);
      const place = { account: at.account.id, fileId: at.file.fileId };
      return this.#onFile(place, ctx, (looked, isAtOnce) =>
        // Each request counts for the account, so the file is not looked up a second time for nothing.
        this.#planNew(ask, ctx, looked, isAtOnce ? at : undefined),
      );
    }).catch(told);
  }

  run(ask: OnlineEditAsk, ctx: ToolContext): Promise<OnlineEdited> {
    const { cloud, store } = this.#p;
    return tellingWaits(cloud(), ctx, store, async () => {
      const allowed = ctx.approved?.target;
      if (allowed === undefined) throw new XinuError('policy_blocked', 'this change was not allowed');
      const { account, fileId } = allowed;
      if (typeof account !== 'string' || typeof fileId !== 'string')
        throw new XinuError('invalid_argument', 'it names no file');
      return this.#onFile({ account, fileId }, ctx, (looked) => this.#run(ask, ctx, allowed, looked));
    });
  }

  /**
   * Works on a file alone. Whatever nobody knows of an earlier edit of it is looked up first, as only then can be said
   * whether this one would do the same once more. `isAtOnce`: nothing came in between.
   */
  async #onFile<T>(
    place: OnlinePlace,
    ctx: ToolContext,
    work: (looked: readonly LookedAt[], isAtOnce: boolean) => Promise<T>,
  ): Promise<T> {
    const looked: LookedAt[] = [];
    const notLooked = (): OpenEdit[] =>
      this.#openAt(place, ctx.key).filter(
        (e) => e.looksBy !== null && !looked.some((l) => l.edit.id === e.id),
      );
    for (;;) {
      // Before its turn and not in it: the look waits for a turn of its own.
      for (const edit of notLooked()) {
        ctx.progress('Looking up what became of an earlier change of this file');
        looked.push({ edit, ...(await this.#find(edit, ctx.signal)) });
      }
      const done = await this.#alone.on(this.#atService(place), ctx.signal, async (hasWaited) =>
        notLooked().length > 0 ? null : { what: await work(looked, !hasWaited && looked.length === 0) },
      );
      if (done !== null) return done.what;
    }
  }
  async #find(
    { actionId, looksBy }: OpenEdit,
    signal: AbortSignal,
  ): Promise<{ found: Found; isLooked: boolean }> {
    try {
      // The action of an older one counts as over, so the engine does not ask for it any more.
      if (looksBy === 'journal') {
        const now = await unlessStopped(this.outcome(actionId), signal);
        return { found: foundIn(now), isLooked: true };
      }
      const { state, receipt } = await unlessStopped(this.#p.reconcile(actionId), signal);
      const isPart = receipt?.ref['part'] === true;
      const found = state === 'failed' ? 'none' : state !== 'confirmed' ? null : isPart ? 'part' : 'whole';
      return { found, isLooked: true };
    } catch {
      // While everything is paused nobody looks, and then it is not known.
      requireGoing({ stopping: this.#p.stopping, signal });
      return { found: null, isLooked: false };
    }
  }

  /** A file is the same one for each account that can open it. */
  #atService({ account, fileId }: OnlinePlace, suite?: string): AtService {
    return { suite: suite ?? this.#p.cloud()?.suiteOf(account) ?? null, fileId };
  }
  /** Whether an edit is of this file. Where nobody can say whose service it was, the id alone counts. */
  #isAt(place: OnlinePlace, of: { account: string; suite?: string }): boolean {
    const [mine, its] = [
      this.#atService(place),
      this.#atService({ ...place, account: of.account }, of.suite),
    ];
    return mine.suite === null || its.suite === null || mine.suite === its.suite;
  }
  #openAt(place: OnlinePlace, but: string | undefined): OpenEdit[] {
    return this.#p.journal.openAt(place.fileId, but).filter((e) => this.#isAt(place, e.online));
  }

  /** The plan, unless that would do once more what an earlier edit has done, or may have. */
  async #planNew(
    ask: OnlineEditAsk,
    ctx: ToolContext,
    looked: readonly LookedAt[],
    at?: Located,
  ): Promise<OnlinePlanned> {
    // The look has found that the edit never came, and its row went with that.
    if (ask.op === 'undo' && looked.some(({ edit, found }) => edit.id === ask.editId && found === 'none'))
      throw new XinuError('conflict', NEVER_CAME);
    const planned = await this.#make(ask, ctx, at);
    if (ask.op === 'undo') return planned;
    return { ...planned, again: this.#onceMore(planned, ask.again, looked, ctx.key) };
  }
  /**
   * The edits before it of which this one does the same once more. Nothing is done twice by accident: what nobody knows the
   * end of stays the only one, and one name can stand for only one earlier edit.
   */
  #onceMore(
    planned: OnlinePlanned,
    named: string | undefined,
    looked: readonly LookedAt[],
    but: string | undefined,
  ): string[] {
    const { online: place, tag } = planned.file;
    const next = 'copy' in planned ? { copy: planned.copy, tag } : planned;
    const same = this.#openAt(place, but).flatMap((edit) => {
      const match = repeatOf(next, edit);
      return match === null ? [] : [{ edit, match }];
    });
    const open = same.find(({ edit }) => edit.found === null)?.edit;
    if (open !== undefined) {
      const isLooked = looked.some((l) => l.edit.id === open.id && l.isLooked);
      throw new XinuError('conflict', whyNotAgain(open, isLooked));
    }
    const lost = countsEachTime(next)
      ? this.#p.journal.lostAt(place.fileId).filter((a) => this.#isAt(place, a))
      : [];
    if (lost.length + same.length > 1)
      throw new XinuError(
        'conflict',
        'this would repeat more than one earlier edit. Nothing was sent. Read the file and ask for each edit separately',
      );
    if (same[0]?.match === 'overlap')
      throw new XinuError(
        'conflict',
        'this overlaps an earlier edit. Nothing was sent. A repeat needs the same rows, each the same number of times',
      );
    const found = same[0]?.edit;
    const id = found?.id ?? lost[0]?.id;
    if (id === named) return id === undefined ? [] : [id];
    if (id === undefined)
      throw new XinuError('conflict', 'there is nothing to repeat by that name. Nothing was sent');
    throw new XinuError('conflict', found === undefined ? whyNotBlindly(id) : whyNotAgain(found, true));
  }

  async #run(
    ask: OnlineEditAsk,
    ctx: ToolContext,
    allowed: JsonObject,
    looked: readonly LookedAt[],
  ): Promise<OnlineEdited> {
    // What does not go out within seconds of the reading that it was planned on never does. It is planned anew, on the
    // sheet as it is by then, and only as long as that comes to the same edit (rule 34).
    for (let [stale, later] = [0, 0]; ;) {
      const planned = await this.#planNew(ask, ctx, looked).catch(told);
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
    const { suite } = this.#atService(file.online);
    const { book } = plan;
    if (book === undefined) throw new XinuError('tool_failed', 'nobody knows on which rows this was planned');
    const id = journal.stage(
      {
        ...{ threadId: ctx.threadId, runId: ctx.runId, actionId: ctx.key ?? null, kind: 'in_place' },
        ...{ path: `online:${account}/${fileId}`, beforeTag: file.tag, afterTag: planned.guard },
        ...{ ownFlag: false, isAltered: true, diff: plan.diff as unknown as Json[], labels },
        ...(planned.records === undefined ? {} : { records: planned.records }),
        online: {
          ...{ account, ...(suite === null ? {} : { suite }), space: ctx.space, fileId },
          ...{ name: file.name, sentAt: null },
          ...{ watched: plan.watched, canUndo: plan.canUndo, steps: plan.steps },
          base: { name: file.name, ...(file.form === undefined ? {} : { form: file.form }) },
          ...(undoes === undefined ? {} : { undoes }),
          ...(planned.again.length === 0 ? {} : { again: planned.again }),
        },
      },
      file.bytes,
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
    journal.taken(id);
    FAULT: await faultAt('online_taken');
    const sent = { compare: { base: file, steps: plan.steps }, isTaken: true, isAtOnce: isAtOnce(file) };
    const now = await this.#readBack({ ...file.online, space: ctx.space, watched: plan.watched }, sent, ctx);
    return this.#told(id, planned, now, ctx);
  }

  /** Reads what the service has said to have taken. Null: nobody could. */
  #readBack(e: Where, sent: Sent, ctx: { runId: string; signal: AbortSignal }): Promise<Seen | null> {
    const look = (): Promise<Seen> => this.#look(e, ctx, sent);
    // A workbook is written into its file some seconds later, so one that does not show the edit yet proves nothing.
    return sent.isAtOnce ? look().catch(() => null) : untilWritten(this.#p.clock, ctx.signal, look, isThere);
  }

  /** What became of an action after a stop: the file itself says it. Null for one that was none of a file online. */
  async outcome(actionId: string): Promise<LookedUp | null> {
    const { journal, stopping } = this.#p;
    const online = journal.ofAction(actionId)?.online;
    if (online == null) return null;
    return this.#alone.on(this.#atService(online, online.suite), stopping, () => this.#outcome(actionId));
  }
  async #outcome(actionId: string): Promise<LookedUp | null> {
    const { journal, stopping } = this.#p;
    const row = journal.ofAction(actionId);
    if (row?.online == null) return null;
    const { online } = row;
    // One that nobody could read again is no more certain than one of which no answer came.
    if (wasSeen(row)) {
      if (online.isFound !== true) journal.found(row.id);
      return endOf(online);
    }
    const { isOfNow, isOver } = journal.standing(actionId);
    // A backup has it as it was then. What went out after that, or never did, only the service can say.
    const sentAt = online.sentAt ?? (isOfNow ? null : row.createdAt);
    if (online.made !== undefined)
      return this.#beside.outcome(this.#cloud(), { ...row, online: { ...online, sentAt } }, stopping);
    if (sentAt !== null) {
      const sent = this.#sentIn(row, { ...online, isTaken: online.isTaken === true || isOver });
      const ctx = { runId: row.runId, signal: stopping };
      const now = sent.isTaken
        ? await this.#readBack(online, sent, ctx).then((what) => (what === null ? null : { what }))
        : await this.#wait(online, sentAt, ctx, sent);
      if (now === null || stopping.aborted || (now === 'never' && online.isPart === true)) return 'unknown';
      if (now !== 'never') return endOf(this.#end(row.id, online, now.what, { isFound: true }));
    }
    journal.drop(row.id);
    return 'not_applied';
  }
  /** What went out, and on which sheet it was planned, as far as that is still there. */
  #sentIn(row: Pick<EditRow, 'earlier'>, online: OnlineEdit): Sent {
    const bytes = this.#p.journal.earlier(row);
    const base = bytes === null ? null : baseOf(online, bytes);
    const { steps, isTaken = false } = online;
    return {
      compare: base === null || steps === undefined ? null : { base, steps },
      ...{ isTaken, isAtOnce: online.base === undefined || isAtOnce(online.base) },
    };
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

  /** The file that this is about, in an account that bots may change files in. */
  async #locate(ask: OnlineEditAsk, { space, threadId, signal }: ToolContext): Promise<Located> {
    const cloud = this.#cloud();
    const named = 'given' in ask ? ask.given : this.#toUndo(ask.editId, threadId).named;
    const at = await cloud.locate(space, named, signal);
    if (!cloud.mayWrite(at.account)) throw notSwitched();
    return at;
  }

  /** `located`: the file, where it was looked up a moment ago. */
  async #make(ask: OnlineEditAsk, ctx: ToolContext, located?: Located): Promise<OnlinePlanned> {
    const cloud = this.#cloud();
    const { signal, threadId } = ctx;
    const at = located ?? (await this.#locate(ask, ctx));
    const back = ask.op === 'undo' ? this.#toUndo(ask.editId, threadId) : null;
    const file = await contentOf(cloud, at.account, at.file, ctx);
    const byCode = ask.op === 'online' ? ask.byCode : undefined;
    const context = byCode?.labels ?? this.#p.files().labels(threadId);
    const known = await file.knownOf(file.tag);
    // An answer names what stands in the file, so the conversation must have it already. Code gives it to none.
    if (byCode === undefined) {
      if (!context.private || !context.untrusted || (isFromOutside(known.labels) && !isFromOutside(context)))
        throw new XinuError('conflict', NOT_READ_YET);
      // Those labels come from any private text of others, so they do not say that it was this file. An undo is of an edit
      // of this conversation, and that began with a reading.
      if (ask.op !== 'undo') this.#requireRead(ask.baseTag, file, threadId);
    }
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
      // The card speaks of the folder in which the file lies, so another one is another change.
      const into = file.file.folder ?? null;
      const [ofFile, ofFolder] = [await who(), await cloud.accessBeside(at.account, file.file, signal)];
      return {
        ...{ file, why, labels, isPlain, again: [] },
        guard: guardOf([account, fileId, 'copy', file.tag, copy.tag, name, into]),
        copy: { ...copy, name, mediaType: this.#beside.typeOf(file) },
        ...{ who: wider(ofFile, ofFolder), access: ofFile, folderAccess: ofFolder },
      };
    }
    const { plan } = got;
    const written = writtenBy(plan.steps).map((h) => h.slice(2));
    return {
      ...{ file, plan, labels, isArranged, again: [], guard: guardOf([account, fileId, ask.op, plan.guard]) },
      isPlain: !isArranged && (ask.op === 'undo' || (await this.#isPlain(written, threadId))),
      ...(ask.op === 'undo' ? { undoes: ask.editId } : {}),
      ...(byCode?.records === undefined ? {} : { records: byCode.records }),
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

  /** This conversation has read this very file, and `baseTag` is what it read. */
  #requireRead(baseTag: string, { online }: OnlineFile, threadId: string): void {
    const tags = this.#p.reads.of(threadId, online);
    if (tags.length === 0) throw new XinuError('conflict', NOT_READ_YET);
    if (!tags.includes(baseTag)) throw new XinuError('conflict', NOT_KNOWN_ANY_MORE);
  }
  /** The file as the bot has read it, or null when that is how it still is. */
  #baseOf(baseTag: string, file: OnlineFile): OnlineFile | null {
    if (baseTag === file.tag) return null;
    const base = this.#p.seen.get(file.online, baseTag);
    if (base !== null) return base;
    throw new XinuError('conflict', NOT_KNOWN_ANY_MORE);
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

  async #ask(now: OnlineFile, base: Base | null, ask: OnlineAsk, signal: AbortSignal): Promise<OnlineAnswer> {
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
    e: Where,
    ctx: { runId: string; signal: AbortSignal },
    { compare, isTaken }: Sent,
  ): Promise<Seen> {
    const { watched } = e;
    const file = await this.#fileNow(e, ctx);
    // Beside what the edit has left, all else of the sheet is held against what it was (rule 32).
    const known = { isDone: isTaken, isSure: isTaken && !isInExcel(file.file) };
    const ask: OnlineAsk = {
      ...{ do: 'look', watched },
      ...(compare === null ? {} : { sent: { steps: compare.steps, ...known } }),
    };
    const got = await this.#ask(file, compare?.base ?? null, ask, ctx.signal);
    if (!('looked' in got) || got.looked.length !== watched.length)
      throw new XinuError('tool_failed', 'nobody has looked at it');
    this.#p.seen.put(file);
    return { file, looked: got.looked, strayed: got.strayed ?? NOTHING, isOwnAlone: compare === null };
  }
  /** By the account of the edit, and where that cannot open the file now, by any other one that can. */
  async #fileNow(
    { account, suite, space, fileId }: Where,
    ctx: { runId: string; signal: AbortSignal },
  ): Promise<OnlineFile> {
    const cloud = this.#cloud();
    const read = async (id: string): Promise<OnlineFile> => {
      const at = await cloud.locate(space, { account: id, fileId }, ctx.signal);
      return contentOf(cloud, at.account, at.file, ctx);
    };
    try {
      return await read(account);
    } catch (e) {
      for (const { id } of cloud.others({ id: account, space }, suite ?? cloud.suiteOf(account))) {
        if (ctx.signal.aborted) break;
        const file = await read(id).catch(() => null);
        if (file !== null) return file;
      }
      throw e;
    }
  }

  #wait(
    e: Where,
    sentAt: number,
    ctx: { runId: string; signal: AbortSignal },
    sent: Sent,
  ): Promise<{ what: Seen } | 'never' | null> {
    return untilSure(this.#p.clock, sentAt, ctx.signal, async (): Promise<Sight<Seen>> => {
      const now = await this.#look(e, ctx, sent);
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
    const compare = { base: planned.file, steps: planned.plan.steps };
    const sent = { compare, isTaken: false, isAtOnce: isAtOnce(planned.file) };
    const now = online?.sentAt == null ? null : await this.#wait(online, online.sentAt, ctx, sent);
    // The service has said that a part of it was done, so a sheet that does not show it proves nothing.
    if (now === null || (now === 'never' && isPart)) {
      journal.letGo(id);
      throw new Lost();
    }
    if (now !== 'never') return this.#told(id, planned, now.what, { threadId: ctx.threadId, isPart });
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
    { isFound = false } = {},
  ): End & { notWritten: string[]; isPart: boolean } {
    const notWritten = (now?.looked ?? []).filter((l) => l.state !== 'after').map((l) => l.name);
    const isLess = isPart || (now !== null && (isElsewhere(now) || now.strayed.notKnown.length > 0));
    // An undo that was done in part, or that nobody has seen, can be asked for again.
    const isWhole = now !== null && notWritten.length === 0 && !isLess;
    const strayed = strayedInto(now?.strayed ?? NOTHING);
    const compared = now?.isOwnAlone === true ? 'own' : undefined;
    this.#p.journal.finish(id, {
      ...{ strayed, compared, isFound },
      ...{ notWritten, isPart: isLess, isUnseen: now === null },
      // What was hit is not in what is kept for undo.
      hasLost: now !== null && hasLost(now),
      ...(now === null ? {} : { leftAs: now.file.tag }),
      ...(undoes !== undefined && isWhole ? { undone: undoes } : {}),
    });
    return {
      ...{ notWritten, isPart: isLess },
      ...(compared === undefined ? {} : { compared }),
      ...(strayed === null ? {} : { strayed }),
    };
  }

  /** `now` is null when it was written and could not be read again. */
  async #told(
    id: string,
    planned: PlannedInPlace,
    now: Seen | null,
    { threadId, isPart = false }: { threadId: string; isPart?: boolean },
  ): Promise<OnlineEdited> {
    FAULT: await faultAt('online_before_end');
    const { file, plan, undoes } = planned;
    const end = this.#end(id, { isPart, ...(undoes === undefined ? {} : { undoes }) }, now);
    if (now !== null) this.#p.reads.note(threadId, file.online, now.file.tag);
    FAULT: await faultAt('online_ended');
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
      ...{ tag: now?.file.tag ?? planned.guard, isSeen: why === null, isUnseen: now === null },
      isPart: end.isPart || notWritten.length > 0,
      there:
        now === null || isElsewhere(now) || strayed.notKnown.length > 0 ? [] : now.looked.flatMap(whenThere),
    };
  }
}
/** What the end of an edit says to whoever wants to do the same. */
function foundIn(end: LookedUp | null): Found {
  if (end === 'not_applied') return 'none';
  if (end === 'in_part') return 'part';
  if (end === 'applied') return 'whole';
  if (end === null || typeof end === 'string' || end.state !== 'applied') return null;
  return end.ref?.['part'] === true ? 'part' : 'whole';
}
/** A sheet of Google shows an edit as soon as it has taken it. */
const isAtOnce = ({ form }: Pick<Base, 'form'>): boolean => form === 'gsheet';
/** `tried`: see `Tried`. `isUndo`: it has taken back another edit itself. */
interface ToUndo {
  named: NamedFile;
  watched: Watched[];
  tried: Tried | undefined;
  isUndo: boolean;
}
type Located = Awaited<ReturnType<CloudFiles['locate']>>;
/** An earlier edit of the same file, and what a look just now has found of it. `isLooked`: false when nobody could look. */
interface LookedAt {
  edit: OpenEdit;
  found: Found;
  isLooked: boolean;
}
interface Seen {
  file: OnlineFile;
  looked: Looked[];
  strayed: Strayed;
  /** Only the places of the edit were looked at, as there is nothing to hold the rest against. */
  isOwnAlone: boolean;
}
/** Where an edit went, and what it was to leave there. */
type Where = Pick<OnlineEdit, 'account' | 'suite' | 'space' | 'fileId' | 'watched'>;
/** What is known of an edit that went out. */
interface Sent {
  /** What went out, and on which sheet it was planned. Null: nobody has that any more, so only its own places tell of it. */
  compare: { base: Base; steps: Step[] } | null;
  /** The service has said that it took it. */
  isTaken: boolean;
  /** It shows at once what it has taken. */
  isAtOnce: boolean;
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

/** Who can open what an edit concerns, for the target that is allowed and to hold it against that right before it goes out. */
export const accessOf = (planned: OnlinePlanned): { access: WhoCanOpen; folderAccess?: WhoCanOpen } =>
  'copy' in planned
    ? { access: planned.access, folderAccess: planned.folderAccess }
    : { access: planned.who };

/** What was allowed, and nothing that has become of it since. */
function requireSame(planned: OnlinePlanned, allowed: JsonObject): void {
  const { file, guard, isPlain } = planned;
  const { account, fileId } = file.online;
  if (allowed['account'] !== account || allowed['fileId'] !== fileId || allowed['change'] !== guard)
    throw new XinuError(
      'conflict',
      'the file is not what it was when this was allowed. Read it again; nothing was changed',
    );
  // Also when fewer can: whoever takes others out right then may be at work in it, and the yes was for another file. Of a
  // copy the file and the folder count each for itself, as one that opens can hide behind the other.
  const now = accessOf(planned);
  if (now.access !== allowed['access'] || now.folderAccess !== allowed['folderAccess'])
    throw new XinuError(
      'conflict',
      'who can open the file is not what it was when this was allowed. Nothing was changed. Make the same call again, so that it is judged as it is now',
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
