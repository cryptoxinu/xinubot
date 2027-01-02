import { extname } from 'node:path';
import type { Json, JsonObject, Labels } from '@xinu/proto';
import { Lost } from '../../connections/files/line.ts';
import type { CloudAccount, CloudFile, CloudFiles, WhoCanOpen } from '../../connections/files/types.ts';
import { defineFaultPoints, faultAt } from '../../engine/fault.ts';
import { dayOf, ownerZone } from '../../engine/zone.ts';
import type { LookedUp } from '../../engine/types.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import type { Store } from '../../store/index.ts';
import { sha256 } from '../../tools/files/hash.ts';
import { requireGoing } from '../../tools/limits.ts';
import type { ToolContext } from '../../tools/types.ts';
import type { Changed } from '../editor.ts';
import type { EditJournal, EditRow, OnlineEdit } from '../journal.ts';
import { madeFile } from '../files.ts';
import type { Compared } from '../same.ts';
import type { ParserProcess } from '../parser-process.ts';
import { endOf } from './ends.ts';
import type { OnlineReads } from './reads.ts';
import { type OnlineFile, contentOf } from './source.ts';
import { type Sight, untilSure } from './waiting.ts';

const POINTS = [
  'online_copy_after_row',
  'online_copy_sent',
  'online_copy_taken',
  'online_copy_ended',
] as const;
FAULT: defineFaultPoints('L45c', POINTS);

/** A changed copy of a file at a service, worked out and checked. Nothing has gone out. */
export interface PlannedCopy {
  file: OnlineFile;
  /** The wider of the two below. */
  who: WhoCanOpen;
  /** Of the old file. */
  access: WhoCanOpen;
  /** Of the folder that the new one comes into. */
  folderAccess: WhoCanOpen;
  guard: string;
  isPlain: boolean;
  labels: Labels;
  copy: Changed & { name: string; mediaType: string };
  /** Why the file itself stays as it is. */
  why: string;
  /** The edits before it of which it does the same once more. */
  again: string[];
}
export interface Copied {
  answer: JsonObject;
  path: string;
  tag: string;
  labels: Labels;
  isSeen: boolean;
  /** Nobody could read it again, so nobody knows whether it is there. */
  isUnseen: boolean;
  /** Not all of it is as it was to be. */
  isPart?: boolean;
  /** The places that were seen to hold what was written. */
  there?: readonly string[];
  /** What alone of a new file was held against what was sent, where its bytes are others. */
  compared?: Compared;
}

export interface BesideParts {
  clock: Clock;
  store: () => Store;
  journal: EditJournal;
  reads: OnlineReads;
  parser: ParserProcess;
}

/** The types of the files that Google makes of a text or a deck of its own when it is read. */
const TYPES: Readonly<Record<string, string | undefined>> = {
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};
/** Names of a file in both services, in letters. */
const LONGEST_STEM = 150;
const MOST_NAMES = 20;
const COPY = / \(edited \d{4}-\d\d-\d\d(?: \d+)?\)$/;
/** A clock at the service and ours do not agree to the second. */
const APART = 5 * 60_000;

/** Puts a changed file beside the old one at a service. It replaces none, whatever its name is (L45c, rule 33). */
export class Beside {
  readonly #p: BesideParts;
  constructor(p: BesideParts) {
    this.#p = p;
  }

  /** `allowed`: the name that somebody has said yes to. */
  async nameFor(cloud: CloudFiles, file: OnlineFile, allowed: unknown, signal: AbortSignal): Promise<string> {
    const { clock, store } = this.#p;
    const ending = extname(file.name);
    // A copy of a copy is the next one of the same file.
    const stem = [...file.name.slice(0, file.name.length - ending.length).replace(COPY, '')]
      .slice(0, LONGEST_STEM)
      .join('');
    const day = dayOf(
      clock.now(),
      store().readTx((r) => ownerZone(r)),
    ).name;
    const isFree = async (name: string): Promise<boolean> =>
      (await cloud.beside(file.account, file.file, name, signal)) === null;
    if (typeof allowed === 'string') {
      const own = allowed.endsWith(ending) ? allowed.slice(0, allowed.length - ending.length) : '';
      if (COPY.test(own) && own.replace(COPY, '') === stem && (await isFree(allowed))) return allowed;
    }
    for (let n = 1; n <= MOST_NAMES; n++) {
      const name = `${stem} (edited ${day}${n === 1 ? '' : ` ${n}`})${ending}`;
      if (await isFree(name)) return name;
    }
    throw new XinuError('conflict', `there are ${MOST_NAMES} changed copies of this file of today already`);
  }
  typeOf = ({ name, file }: OnlineFile): string => TYPES[extname(name).toLowerCase()] ?? file.mediaType;

  /** The row first, then the bytes, once, and then the new file is read as anybody would read it. */
  async run(cloud: CloudFiles, planned: PlannedCopy, ctx: ToolContext): Promise<Copied> {
    const { journal } = this.#p;
    const { file, copy, labels } = planned;
    const { account, fileId } = file.online;
    const suite = cloud.suiteOf(account);
    const id = journal.stage(
      {
        ...{ threadId: ctx.threadId, runId: ctx.runId, actionId: ctx.key ?? null, kind: 'copy' },
        ...{ path: `online:${account}/${fileId}/${copy.name}`, beforeTag: file.tag, afterTag: copy.tag },
        ...{ ownFlag: false, isAltered: true, diff: copy.lines as unknown as Json[], labels },
        online: {
          ...{ account, ...(suite === null ? {} : { suite }), space: ctx.space, fileId, name: file.name },
          ...{ sentAt: null, watched: [], canUndo: false, made: { name: copy.name, fileId: null } },
          ...(planned.again.length === 0 ? {} : { again: planned.again }),
        },
      },
      copy.bytes,
    );
    FAULT: await faultAt('online_copy_after_row');
    let made: CloudFile;
    let isBeside = true;
    try {
      ({ file: made, isBeside } = await cloud.upload(file.account, file.file, {
        ...{ name: copy.name, mediaType: copy.mediaType, bytes: copy.bytes },
        ...{ runId: ctx.runId, signal: ctx.signal },
        mayGo: (known) => {
          requireGoing(ctx);
          if (known !== null) journal.madeAs(id, known);
          journal.sent(id);
        },
      }));
    } catch (e) {
      if (!(e instanceof Lost)) {
        journal.drop(id);
        throw e;
      }
      made = await this.#afterLost(cloud, id, ctx);
    }
    FAULT: await faultAt('online_copy_sent');
    // It is there, whatever becomes of the look. The answer says when nobody has read it.
    journal.taken(id, made.fileId);
    FAULT: await faultAt('online_copy_taken');
    const read = await contentOf(cloud, file.account, made, ctx).catch(() => null);
    const like = read === null ? null : await this.#likeness(copy, read, ctx);
    const isPart = like?.isSame === false;
    journal.finish(id, { isPart, isUnseen: like === null, compared: like?.compared });
    // The bot knows what it holds only where that is what was sent.
    if (read !== null && like?.isSame === true) this.#p.reads.note(ctx.threadId, read.online, read.tag);
    FAULT: await faultAt('online_copy_ended');
    const why = [
      planned.why,
      ...(isBeside ? [] : ['the service let it lie only at the top of the drive, and not in that folder']),
      ...(read === null ? ['nobody could read it again afterwards'] : []),
      ...(read !== null && like === null ? ['nobody could compare it with what was sent'] : []),
      ...(like?.compared === undefined ? [] : [comparison(like.compared, like.isSame)]),
    ].join('; ');
    const answer: JsonObject = {
      ...{
        editId: id,
        state: like?.isSame === true ? 'copy' : 'partial',
        name: made.name,
        account,
        fileId: made.fileId,
      },
      ...(read === null ? {} : { tag: read.tag }),
      ...{ unchanged: file.name, why },
      ...(journal.hasCopyLike(copy.name, ctx.threadId, id) ? {} : { first: true }),
      ...(copy.lines.length === 0 ? {} : { diff: copy.lines.slice(0, MOST_SHOWN) as unknown as Json }),
      ...copy.told,
    };
    return {
      ...{ answer, path: `${account}/${made.fileId}`, tag: read?.tag ?? copy.tag, labels },
      ...{ isSeen: like?.isSame === true, isUnseen: like === null, isPart },
      ...(like?.compared === undefined ? {} : { compared: like.compared }),
    };
  }

  /** What became of a copy after a stop. That there is one proves nothing: it is read as it would have been then. */
  async outcome(
    cloud: CloudFiles,
    row: Pick<EditRow, 'id' | 'afterTag' | 'runId' | 'earlier'> & { online: OnlineEdit },
    signal: AbortSignal,
  ): Promise<LookedUp> {
    const { journal, clock } = this.#p;
    const { online } = row;
    if (online.sentAt !== null) {
      const now = await untilSure(clock, online.sentAt, signal, () =>
        this.#find(cloud, online, row.afterTag, { runId: row.runId, signal }),
      );
      // One that the service has taken and that is not there has been taken away since.
      if (now === null || (now === 'never' && online.isTaken === true)) return 'unknown';
      if (now !== 'never') {
        const ctx = { runId: row.runId, signal };
        const { fileId } = now.what.file;
        const read = await cloud
          .locate(online.space, { account: now.what.by, fileId }, signal)
          .then((at) => contentOf(cloud, at.account, at.file, ctx))
          .catch(() => null);
        const sent = { tag: row.afterTag, bytes: journal.earlier(row) };
        const like = read === null ? null : await this.#likeness(sent, read, ctx);
        // It stays open, so that a later look can still say it.
        if (like === null) return 'unknown';
        const { isSame, compared } = like;
        journal.madeAs(row.id, fileId);
        journal.finish(row.id, { isPart: !isSame, compared, isFound: true });
        return endOf({ isPart: !isSame, ...(compared === undefined ? {} : { compared }) });
      }
    }
    journal.drop(row.id);
    return 'not_applied';
  }

  async #afterLost(cloud: CloudFiles, id: string, ctx: ToolContext): Promise<CloudFile> {
    const { journal, clock } = this.#p;
    const row = journal.read(id, ctx.threadId);
    const { online = null, afterTag = '' } = row ?? {};
    const now =
      online?.sentAt == null
        ? null
        : await untilSure(clock, online.sentAt, ctx.signal, () => this.#find(cloud, online, afterTag, ctx));
    if (now === null) {
      journal.letGo(id);
      throw new Lost();
    }
    if (now !== 'never') return now.what.file;
    journal.drop(id);
    throw new XinuError('tool_failed', 'the service did not take the new file, and there is none. Try again');
  }

  /** The new file by the account of the edit, and where that cannot look now, by any other one that can open it. */
  async #find(
    cloud: CloudFiles,
    online: OnlineEdit,
    tag: string,
    ctx: { runId: string; signal: AbortSignal },
  ): Promise<Sight<Sighted>> {
    const own = { id: online.account, space: online.space };
    const suite = cloud.suiteOf(own.id);
    try {
      // An account that is gone sees nothing, which says nothing of the file.
      if (suite === null) throw noSuchAccount();
      return await this.#findBy(cloud, own, { online, tag }, ctx);
    } catch (e) {
      for (const other of cloud.others(own, online.suite ?? suite)) {
        if (ctx.signal.aborted) break;
        const now = await this.#findBy(cloud, other, { online, tag }, ctx).catch(() => null);
        // What another account does not see may be there all the same.
        if (now?.there === true) return now;
      }
      throw e;
    }
  }
  /** By the id that it was given, or by its name and what it holds. */
  async #findBy(
    cloud: CloudFiles,
    at: CloudAccount,
    { online: { fileId, made, sentAt }, tag }: { online: OnlineEdit; tag: string },
    ctx: { runId: string; signal: AbortSignal },
  ): Promise<Sight<Sighted>> {
    if (made === undefined) return null;
    if (made.fileId !== null)
      try {
        const file = await cloud.meta(at, made.fileId, ctx.signal);
        return { there: true, what: { file, by: at.id } };
      } catch (e) {
        if (e instanceof XinuError && e.code === 'not_found') return { there: false };
        throw e;
      }
    const old = await cloud.meta(at, fileId, ctx.signal);
    const found = await cloud.beside(at, old, made.name, ctx.signal);
    if (found === null) return { there: false };
    const { bytes } = await cloud.read(at, found, ctx);
    // An organisation's drive writes marks of its own into the file, and nobody else gives a file such a name just then.
    const isOfThen = found.isOfOrganisation === true && found.dates.made >= (sentAt ?? Infinity) - APART;
    return sha256(bytes) === tag || isOfThen ? { there: true, what: { file: found, by: at.id } } : null;
  }

  /** Whether a new file holds what was sent, and what of it was compared where not each byte is the same. */
  async #likeness(
    sent: { tag: string; bytes: Uint8Array | null },
    read: OnlineFile,
    { signal }: { signal: AbortSignal },
  ): Promise<Likeness | null> {
    if (read.tag === sent.tag) return { isSame: true };
    if (sent.bytes === null) return null;
    const files = { input: read, other: madeFile(read.name, sent.bytes) };
    return this.#p.parser.work(files, { work: { is: 'same' }, signal }).then(
      ({ answer: { isSame, compared } }): Likeness | null => {
        if (compared === 'kind' || compared === 'sheets' || compared === 'length')
          return { isSame: false, compared };
        return compared === 'cells' || compared === 'text' ? { isSame: isSame === true, compared } : null;
      },
      () => null,
    );
  }
}
const noSuchAccount = (): XinuError => new XinuError('not_found', 'the account by which it was made is gone');
/** A new file, and the account that sees it. */
interface Sighted {
  file: CloudFile;
  by: string;
}
interface Likeness {
  isSame: boolean;
  compared?: Compared;
}
/** What was seen of a file into which the service has written something of its own, and no more than that. */
function comparison(what: Compared, isSame: boolean): string {
  if (what === 'kind') return 'the file types differ. No cells were compared and no text was checked';
  if (what === 'sheets') return 'the sheet names, order or visibility differ. No cells were compared';
  if (what === 'length') return 'the files have different numbers of readable parts. No text was compared';
  const scope =
    what === 'cells'
      ? 'its cells alone were compared with what was sent'
      : 'the text that a bot can read in it was compared with what was sent, and nothing else';
  const result = isSame ? 'That is the same' : 'That differs. It may be that somebody has saved it since';
  const rest = what === 'cells' ? 'charts, pictures and the look' : 'pictures and the look';
  return `${scope}. ${result}. Nobody has compared the rest, such as ${rest}`;
}
const MOST_SHOWN = 40;
