import type {
  FileEditAnswer,
  FileEditRequest,
  HomeFile,
  HomeFileQuery,
  HomeHistory,
  HomeHistoryQuery,
  HomeRevertRequest,
  Json,
} from '@xinu/proto';
import { forwardDiff, MOST_PREVIEW } from '../../bots/ends.ts';
import { type LoggedChange, changesOf, findChange } from '../../bots/home-log.ts';
import { frontOf } from '../../bots/front-matter.ts';
import { capOf, kindOf } from '../../bots/home-paths.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import { NotPlain, plainDocument } from '../../plain-yaml.ts';
import { type RouteInput, mount } from '../../routes.ts';
import type { SealedFile } from '../../bots/file-words.ts';
import { Visibility, hidden } from '../private.ts';
import { MOST_CARD, shippedVoices } from '../../voices/load.ts';
import { type BotRoutes, editFile, sealed } from './bots.ts';

const DEFAULT_LIMIT = 50;
const ok = <R>(response: R): { status: number; response: R } => ({ status: 200, response });

/** The files under `home/` as they are in force, their history, and one change taken back. */
export function mountHome(o: Pick<BotRoutes, 'home' | 'edits' | 'ends' | 'words'>): void {
  /** They count as long as `home/` has no file at the same path. */
  let read: ReadonlyMap<string, string> | null = null;
  const shipped = (): ReadonlyMap<string, string> => (read ??= shippedVoices());
  mount<RouteInput<unknown, HomeFileQuery>, HomeFile>('GET /home/file', {
    handle(t, { query: { path } }, { deviceId }) {
      const seen = new Visibility(t, deviceId);
      if (!seen.file(path)) return hidden('file');
      const view = o.home().view(t);
      const commit = (p: string): string => o.home().lastChange(t, p)?.commit ?? '';
      if (kindOf(path) !== null) {
        const text = view?.read(path) ?? shipped().get(path);
        if (text === undefined) throw new XinuError('not_found', 'no such file');
        return ok({ ...{ path, text, commit: commit(path) }, ...aboutText(path, text) });
      }
      const folder = `${path.replace(/\/$/, '')}/`;
      const below = [...(view?.list(folder.slice(0, -1)) ?? []), ...shipped().keys()];
      const files = [...new Set(below)]
        .filter((p) => p.startsWith(folder) && kindOf(p) !== null && seen.file(p))
        .sort();
      if (files.length === 0) throw new XinuError('not_found', 'no such file');
      return ok({ path, text: '', commit: '', files: files.map((p) => ({ path: p, commit: commit(p) })) });
    },
  });

  mount<RouteInput<FileEditRequest>, FileEditAnswer>('POST /home/file', {
    prepare: ({ body }) => sealed(o, body),
    undo: (prepared) => o.words()?.undo(prepared as SealedFile | undefined),
    handle: (t, { body }, c, prepared) => editFile(o, t, body, c.deviceId, prepared),
  });

  mount<RouteInput<unknown, HomeHistoryQuery>, HomeHistory>('GET /home/history', {
    handle(t, { query: { path, limit = DEFAULT_LIMIT } }, { deviceId }) {
      let room = MOST_SHOWN;
      const commits = shownChanges(t, path, Number(limit), new Visibility(t, deviceId)).map((c) => {
        const { change, isWhole } = c;
        if (!isWhole) return { ...change, stays: 'unavailable' as const };
        const shown = lookAt(o, t, change, path.replace(/\/$/, ''), Math.min(room, MOST_PREVIEW));
        room -= (shown.diff?.length ?? 0) + (shown.back?.length ?? 0);
        return { ...change, ...shown };
      });
      return ok({ commits });
    },
  });

  mount<RouteInput<HomeRevertRequest>, FileEditAnswer>('POST /home/revert', {
    handle(t, { body }, { deviceId }) {
      const seen = new Visibility(t, deviceId);
      const change = findChange(t, body.commit);
      if (change?.paths.every((p) => seen.file(p, { before: true })) === false) return hidden('change');
      return ok(o.ends.revert(t, body.commit, { kind: 'owner', deviceId }));
    },
  });
}

/**
 * The changes that this device may hear of, the newest first. One that also touched private work of another device names
 * the other files alone, and is not whole: its text is not shown.
 */
function shownChanges(
  r: Reader,
  path: string,
  limit: number,
  seen: Visibility,
): { change: LoggedChange; isWhole: boolean }[] {
  for (let asked = limit; ; asked *= 2) {
    const all = changesOf(r, path, asked);
    const shown = all.flatMap((change) => {
      const paths = change.paths.filter((p) => seen.file(p, { before: true }));
      if (paths.length === 0 && change.paths.length > 0) return [];
      return [{ change: { ...change, paths }, isWhole: paths.length === change.paths.length }];
    });
    if (shown.length >= limit || all.length < asked) return shown.slice(0, limit);
  }
}

/** What an app needs for a form over the file: its values, and how long the text may be. */
function aboutText(path: string, text: string): Pick<HomeFile, 'data' | 'cap'> {
  const cap = path.endsWith('/CARD.md') ? MOST_CARD : capOf(path);
  try {
    const data = /\.ya?ml$/.test(path)
      ? (plainDocument(text).doc.toJS() as Json)
      : text.startsWith('---\n')
        ? (frontOf(text) as Json)
        : undefined;
    return { ...(cap === null ? {} : { cap }), ...(data === undefined || data === null ? {} : { data }) };
  } catch (e) {
    // It was written on the disk, and the text shows what is wrong with it.
    if (!(e instanceof NotPlain || e instanceof XinuError)) throw e;
    return cap === null ? {} : { cap };
  }
}

/** The space for all the changes of one answer. */
const MOST_SHOWN = 1_000_000;

interface Shown {
  /** What it changed, of the files that were asked for. Not there when it is too long to be shown. */
  diff?: string;
  /** What taking it back would change now, in every file. Not there when that cannot be done, or not be shown. */
  back?: string;
  /** Why the owner cannot take the change back here. */
  stays?: 'later' | 'done' | 'first' | 'remove' | 'unavailable';
}

function lookAt(
  o: Pick<BotRoutes, 'home' | 'ends'>,
  r: Reader,
  change: LoggedChange,
  path: string,
  room: number,
): Shown {
  const sides = o.home().sides(r, change.changeId);
  const diff = forwardDiff(sides, path);
  const shown: Shown = diff.length > room ? {} : { diff };
  if (sides.before === null) return { ...shown, stays: 'first' };
  try {
    const { back } = o.ends.preview(r, sides);
    if (back.length > room - (shown.diff?.length ?? 0)) return { ...shown, stays: 'unavailable' };
    return { ...shown, back };
  } catch (e) {
    if (!(e instanceof XinuError) || e.code !== 'conflict') throw e;
    const reason = e.details?.['reason'];
    if (reason === 'remove' || reason === 'unavailable') return { ...shown, stays: reason };
    return { ...shown, stays: e.details?.['path'] === undefined ? 'done' : 'later' };
  }
}
