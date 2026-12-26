import type { Json, JsonObject, Labels } from '@xinu/proto';
import { notSwitched } from '../../connections/files/drives.ts';
import { Lost } from '../../connections/files/line.ts';
import type { CloudAccount, CloudFiles, WhoCanOpen } from '../../connections/files/types.ts';
import type { NamedFile } from '../../connections/files/which.ts';
import { pause } from '../../clock.ts';
import { defineFaultPoints, faultAt } from '../../engine/fault.ts';
import { XinuError } from '../../errors.ts';
import type { StoreAccess } from '../../policy/facts.ts';
import type { Clock } from '../../ports.ts';
import { sha256 } from '../../tools/files/hash.ts';
import { type FileParts, joined } from '../../tools/files/parts.ts';
import { addsOnlyGiven } from '../../tools/files/given-addresses.ts';
import { isFromOutside } from '../../tools/labels.ts';
import { requireGoing } from '../../tools/limits.ts';
import type { ToolContext } from '../../tools/types.ts';
import type { CellChange } from '../edits.ts';
import type { EditJournal, OnlineEdit } from '../journal.ts';
import { DocFault } from '../limits.ts';
import { type ParserProcess, Unread } from '../parser-process.ts';
import { type OnlineFile, type Snapshots, contentOf } from './source.ts';
import type { Looked, OnlinePlan, Watched } from './steps.ts';
import { checkSteps } from './trusted.ts';
import type { OnlineAnswer, OnlineAsk } from './work.ts';

const POINTS = ['online_after_row', 'online_sent', 'online_before_end'] as const;
FAULT: defineFaultPoints('L45c', POINTS);

/** What a tool asks for of a sheet that exists at a service alone. */
export type OnlineEditAsk =
  { op: 'online'; given: NamedFile; baseTag: string; changes: CellChange[] } | { op: 'undo'; editId: string };

/** All that an edit would do, worked out on the sheet as it is now. Nothing has gone out. */
export interface OnlinePlanned {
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
export interface OnlineEdited {
  answer: JsonObject;
  /** `account/file` and what was read there afterwards. */
  path: string;
  tag: string;
  labels: Labels;
  isSeen: boolean;
}

export interface OnlineParts {
  cloud: () => CloudFiles | null;
  files: () => FileParts;
  parser: ParserProcess;
  journal: EditJournal;
  seen: Snapshots;
  clock: Clock;
  /** The end of the daemon: whoever looks after a lost answer stops then. */
  stopping: AbortSignal;
}

const SECOND = 1_000;
/**
 * When it is looked again after an answer was lost, counted from the sending. Google ends a request of its own that takes
 * more than three minutes, so what is not there by then does not come any more.
 */
const LOOKS = [2, 6, 15, 35, 65, 120, 185].map((s) => s * SECOND);
const NEVER_COMES = 180 * SECOND;
const HISTORY = 'The history of versions at the service has the sheet as it was';

/** Changes sheets where they are, by an account that the owner has allowed to edit (L45c, rules 28 to 34). */
export class OnlineEditor {
  readonly #p: OnlineParts;
  constructor(p: OnlineParts) {
    this.#p = p;
  }

  /** Whether an edit that shall be taken back was one at a service. */
  has(editId: string, threadId: string): boolean {
    return this.#p.journal.read(editId, threadId)?.online != null;
  }

  /** Who can open the sheet of a target, asked at the service afresh. */
  async access({ account, space, fileId, name }: JsonObject): Promise<StoreAccess> {
    if (typeof account !== 'string' || typeof space !== 'string' || typeof fileId !== 'string')
      throw new XinuError('invalid_argument', 'it names no sheet');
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
    const { file, plan, labels, undoes } = planned;
    const { journal } = this.#p;
    const { account, fileId } = file.place;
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
    const now = await this.#look(file.account, fileId, plan.watched, ctx).catch(() => null);
    return this.#told(id, planned, now);
  }

  /** What became of an action after a stop: the sheet itself says it. Null for one that was none of a sheet online. */
  async outcome(actionId: string): Promise<'applied' | 'not_applied' | 'unknown' | null> {
    const { journal, stopping } = this.#p;
    const row = journal.ofAction(actionId);
    if (row?.online == null) return null;
    if (row.state !== 'staged') return 'applied';
    const { sentAt } = row.online;
    if (sentAt !== null) {
      const now = await this.#wait(row.online, sentAt, { runId: row.runId, signal: stopping });
      if (now === null) return 'unknown';
      if (now !== 'never') {
        this.#end(row.id, row.online, now.looked);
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
      );
    return cloud;
  }

  async #make(ask: OnlineEditAsk, ctx: ToolContext): Promise<OnlinePlanned> {
    const cloud = this.#cloud();
    const { signal, threadId } = ctx;
    const { named, baseTag, work } =
      ask.op === 'undo'
        ? this.#toUndo(ask.editId, threadId)
        : { named: ask.given, baseTag: ask.baseTag, work: { do: 'plan', changes: ask.changes } as const };
    const at = await cloud.locate(ctx.space, named, signal);
    if (!at.file.nativeSheet)
      throw new XinuError(
        'unsupported',
        'only a sheet of Google Sheets is changed in its place. A copy of this file in an opened folder can be changed',
      );
    if (!cloud.mayWrite(at.account)) throw notSwitched();
    const file = await contentOf(cloud, at.account, at.file, ctx);
    const known = await file.knownOf(file.tag);
    const context = this.#p.files().labels(threadId);
    // An answer names what stands in the sheet, so the conversation must have it already.
    if (!context.private || !context.untrusted || (isFromOutside(known.labels) && !isFromOutside(context)))
      throw new XinuError('conflict', 'read the sheet first in this conversation. Nothing was changed');
    const isSame = baseTag === null || baseTag === file.tag;
    const base = isSame ? null : this.#p.seen.get(file.place, baseTag);
    if (!isSame && base === null)
      throw new XinuError(
        'conflict',
        'the sheet has changed since it was read, and what was read is not known any more. Read it again; nothing was changed',
      );
    const got = await this.#ask(file, base, work, signal);
    if (!('plan' in got)) throw new XinuError('tool_failed', 'no plan came of it');
    const { plan } = got;
    const sends = [...plan.sends, ...checkSteps(plan, work)];
    const guard = sha256(
      Buffer.from(JSON.stringify([file.place.account, file.place.fileId, ask.op, plan.guard])),
    );
    // Asked last, so that as little time as can be lies between this and the answer to the owner.
    const who = await cloud.access(at.account, at.file.fileId, signal);
    return {
      ...{ file, plan: { ...plan, sends: [...new Set(sends)] }, who, guard },
      labels: joined([context, known.labels]),
      isPlain: ask.op === 'undo' || (await this.#isPlain(plan, threadId)),
      ...(ask.op === 'undo' ? { undoes: ask.editId } : {}),
    };
  }

  #toUndo(editId: string, threadId: string): { named: NamedFile; baseTag: null; work: Back } {
    const row = this.#p.journal.read(editId, threadId);
    if (row?.online == null) throw new XinuError('not_found', 'there is no such edit in this conversation');
    const { online, state } = row;
    if (state === 'undone') throw new XinuError('conflict', 'this edit is undone already');
    if (online.sentAt === null) throw new XinuError('conflict', 'this edit was never carried out');
    if (!online.canUndo)
      throw new XinuError('unsupported', `this edit cannot be taken back here. ${HISTORY}`);
    const { account, fileId, watched } = online;
    return { named: { account, fileId }, baseTag: null, work: { do: 'back', watched } };
  }

  /** Words of the owner can hide in an address that somebody else made the bot put together. */
  async #isPlain({ steps }: OnlinePlan, threadId: string): Promise<boolean> {
    const given = await this.#p.files().addresses(threadId);
    return steps.every(
      (s) => s.step !== 'put' || addsOnlyGiven('', s.holds.slice(2), { given, isTable: false }),
    );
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

  /** Reads the sheet again and says of everything that an edit has left whether it is there. */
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

  /**
   * An answer was lost, and nothing is sent twice: it is looked until the edit is there, or until it cannot come any more.
   * Null: nobody can say it.
   */
  async #wait(
    e: Pick<OnlineEdit, 'account' | 'space' | 'fileId' | 'watched'>,
    sentAt: number,
    ctx: { runId: string; signal: AbortSignal },
  ): Promise<Seen | 'never' | null> {
    const { clock } = this.#p;
    for (;;) {
      const since = (): number => clock.now() - sentAt;
      const [first = 0] = LOOKS;
      if (since() < first) await pause(clock, first - since(), ctx.signal);
      if (ctx.signal.aborted) return null;
      const from = since();
      const now = await this.#look({ id: e.account, space: e.space }, e.fileId, e.watched, ctx).catch(
        () => null,
      );
      if (now?.looked.some((l) => l.state === 'after') === true) return now;
      // A clock that was set back says nothing, and then it is asked again later.
      if (from >= NEVER_COMES && now?.looked.every((l) => l.state === 'before') === true) return 'never';
      const next = LOOKS.find((at) => at > since());
      if (next === undefined) return null;
      await pause(clock, next - since(), ctx.signal);
    }
  }

  async #afterLost(id: string, planned: OnlinePlanned, ctx: ToolContext): Promise<OnlineEdited> {
    const { journal } = this.#p;
    const online = journal.read(id, ctx.threadId)?.online;
    const now = online?.sentAt == null ? null : await this.#wait(online, online.sentAt, ctx);
    if (now === null) {
      journal.letGo(id);
      throw new Lost();
    }
    if (now !== 'never') return this.#told(id, planned, now);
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
  async #told(id: string, planned: OnlinePlanned, now: Seen | null): Promise<OnlineEdited> {
    FAULT: await faultAt('online_before_end');
    const { file, plan, undoes } = planned;
    const notWritten = this.#end(id, undoes === undefined ? {} : { undoes }, now?.looked ?? []);
    const why =
      now === null
        ? 'the service has taken it, but the sheet could not be read again, so nobody has seen that it is there'
        : notWritten.length > 0
          ? 'somebody has changed these places right after the edit, so they hold something else now'
          : null;
    const { cells } = plan.counts;
    const answer: JsonObject = {
      ...{ editId: id, state: why === null ? 'done' : 'partial', name: file.name, ...file.place },
      ...(now === null ? {} : { tag: now.file.tag }),
      ...(why === null ? {} : { why }),
      ...(notWritten.length === 0 ? {} : { notWritten: notWritten.slice(0, MOST_NAMED) }),
      counts: { cells },
      diff: plan.diff.slice(0, MOST_SHOWN) as unknown as Json,
      ...filled({ stale: plan.stale, sends: plan.sends, asText: plan.asText, notes: plan.notes }),
      ...(plan.canUndo ? {} : { undo: HISTORY }),
    };
    return {
      ...{ answer, path: `${file.place.account}/${file.place.fileId}`, labels: planned.labels },
      ...{ tag: now?.file.tag ?? planned.guard, isSeen: why === null },
    };
  }
}
type Back = Extract<OnlineAsk, { do: 'back' }>;
interface Seen {
  file: OnlineFile;
  looked: Looked[];
}
/** Lines and names that a model reads back. The counts say how many there are. */
const [MOST_SHOWN, MOST_NAMED] = [40, 50];
const filled = (o: Record<string, string[]>): JsonObject =>
  Object.fromEntries(Object.entries(o).filter(([, all]) => all.length > 0));

/** What was allowed, and nothing that has become of it since. */
function requireSame({ file, guard, who, plan, isPlain }: OnlinePlanned, allowed: JsonObject): void {
  const { account, fileId } = file.place;
  if (allowed['account'] !== account || allowed['fileId'] !== fileId || allowed['change'] !== guard)
    throw new XinuError(
      'conflict',
      'the sheet is not what it was when this was allowed. Read it again; nothing was changed',
    );
  if (who !== 'only_owner' && who !== allowed['access'])
    throw new XinuError(
      'conflict',
      'other people can open the sheet now who could not when this was allowed. Nothing was changed',
    );
  if ((allowed['keepsEarlier'] === true && !plan.canUndo) || (allowed['plain'] === true && !isPlain))
    throw new XinuError(
      'conflict',
      'it was allowed because it can be taken back, which does not hold any more. Try again; nothing was changed',
    );
}

/** The words of a sheet that was not read, or cannot be changed so, for whoever has asked. */
function told(e: unknown): never {
  const fault = e instanceof Unread ? e.fault : e;
  if (fault instanceof DocFault) throw new XinuError(fault.code, fault.message);
  throw e;
}
