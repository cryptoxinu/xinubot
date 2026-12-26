import { extname } from 'node:path';
import type { Json, JsonObject, Labels } from '@xinu/proto';
import { Lost } from '../../connections/files/line.ts';
import type { CloudFile, CloudFiles, WhoCanOpen } from '../../connections/files/types.ts';
import { defineFaultPoints, faultAt } from '../../engine/fault.ts';
import { dayOf, ownerZone } from '../../engine/zone.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import type { Store } from '../../store/index.ts';
import { sha256 } from '../../tools/files/hash.ts';
import { requireGoing } from '../../tools/limits.ts';
import type { ToolContext } from '../../tools/types.ts';
import type { Changed } from '../editor.ts';
import type { EditJournal, OnlineEdit } from '../journal.ts';
import { madeFile } from '../files.ts';
import type { ParserProcess } from '../parser-process.ts';
import { type OnlineFile, contentOf } from './source.ts';
import { type Sight, untilSure } from './waiting.ts';

const POINTS = ['online_copy_after_row', 'online_copy_sent'] as const;
FAULT: defineFaultPoints('L45c', POINTS);

/** A changed copy of a file at a service, worked out and checked. Nothing has gone out. */
export interface PlannedCopy {
  file: OnlineFile;
  /** Of the old file and of the folder that the new one comes into, the wider of both. */
  who: WhoCanOpen;
  guard: string;
  isPlain: boolean;
  labels: Labels;
  copy: Changed & { name: string; mediaType: string };
  /** Why the file itself stays as it is. */
  why: string;
}
export interface Copied {
  answer: JsonObject;
  path: string;
  tag: string;
  labels: Labels;
  isSeen: boolean;
}

export interface BesideParts {
  clock: Clock;
  store: () => Store;
  journal: EditJournal;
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
    const id = journal.stage(
      {
        ...{ threadId: ctx.threadId, runId: ctx.runId, actionId: ctx.key ?? null, kind: 'copy' },
        ...{ path: `online:${account}/${fileId}/${copy.name}`, beforeTag: file.tag, afterTag: copy.tag },
        ...{ ownFlag: false, isAltered: true, diff: copy.lines as unknown as Json[], labels },
        online: {
          ...{ account, space: ctx.space, fileId, name: file.name, sentAt: null, watched: [] },
          ...{ canUndo: false, made: { name: copy.name, fileId: null } },
        },
      },
      null,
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
    const read = await contentOf(cloud, file.account, made, ctx).catch(() => null);
    const isSame =
      read !== null && (read.tag === copy.tag || (await this.#isSame(copy, read, ctx).catch(() => false)));
    journal.madeAs(id, made.fileId);
    journal.seen(id, []);
    const why = [
      planned.why,
      ...(isBeside ? [] : ['the service let it lie only at the top of the drive, and not in that folder']),
      ...(read === null ? ['nobody could read it again afterwards'] : []),
      ...(read !== null && !isSame
        ? ['what lies there now is not what was sent, so somebody has saved it since']
        : []),
    ].join('; ');
    const answer: JsonObject = {
      ...{ editId: id, state: isSame ? 'copy' : 'partial', name: made.name, account, fileId: made.fileId },
      ...(read === null ? {} : { tag: read.tag }),
      ...{ unchanged: file.name, why },
      ...(journal.hasCopyLike(copy.name, ctx.threadId, id) ? {} : { first: true }),
      ...(copy.lines.length === 0 ? {} : { diff: copy.lines.slice(0, MOST_SHOWN) as unknown as Json }),
      ...copy.told,
    };
    return {
      ...{ answer, path: `${account}/${made.fileId}`, tag: read?.tag ?? copy.tag, labels, isSeen: isSame },
    };
  }

  /** What became of a copy after a stop. */
  async outcome(
    cloud: CloudFiles,
    row: { id: string; afterTag: string; runId: string; online: OnlineEdit },
    signal: AbortSignal,
  ): Promise<'applied' | 'not_applied' | 'unknown'> {
    const { journal, clock } = this.#p;
    const { online } = row;
    if (online.sentAt !== null) {
      const now = await untilSure(clock, online.sentAt, signal, () =>
        this.#find(cloud, online, row.afterTag, { runId: row.runId, signal }),
      );
      if (now === null) return 'unknown';
      if (now !== 'never') {
        journal.madeAs(row.id, now.what.fileId);
        journal.seen(row.id, []);
        return 'applied';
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
    if (now !== 'never') return now.what;
    journal.drop(id);
    throw new XinuError('tool_failed', 'the service did not take the new file, and there is none. Try again');
  }

  /** The new file, by the id that it was given or by its name and what it holds. */
  async #find(
    cloud: CloudFiles,
    { account, space, fileId, made, sentAt }: OnlineEdit,
    tag: string,
    ctx: { runId: string; signal: AbortSignal },
  ): Promise<Sight<CloudFile>> {
    if (made === undefined) return null;
    const at = { id: account, space };
    if (made.fileId !== null)
      try {
        return { there: true, what: await cloud.meta(at, made.fileId, ctx.signal) };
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
    return sha256(bytes) === tag || isOfThen ? { there: true, what: found } : null;
  }

  async #isSame(copy: PlannedCopy['copy'], read: OnlineFile, { signal }: ToolContext): Promise<boolean> {
    const sent = madeFile(read.name, copy.bytes);
    const { answer } = await this.#p.parser.work(
      { input: read, other: sent },
      { work: { is: 'same' }, signal },
    );
    return answer['isSame'] === true;
  }
}
const MOST_SHOWN = 40;
