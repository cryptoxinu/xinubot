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
import { diffOf } from '../../bots/git/lines.ts';
import { type LoggedChange, changesOf } from '../../bots/home-log.ts';
import type { HomeRepo } from '../../bots/home-repo.ts';
import { frontOf } from '../../bots/front-matter.ts';
import { capOf, kindOf } from '../../bots/home-paths.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import { NotPlain, plainDocument } from '../../plain-yaml.ts';
import { type RouteInput, mount } from '../../routes.ts';
import type { SealedFile } from '../../bots/file-words.ts';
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
    handle(t, { query: { path } }) {
      const view = o.home().view(t);
      const commit = (p: string): string => o.home().lastChange(t, p)?.commit ?? '';
      if (kindOf(path) !== null) {
        const text = view?.read(path) ?? shipped().get(path);
        if (text === undefined) throw new XinuError('not_found', 'no such file');
        return ok({ ...{ path, text, commit: commit(path) }, ...aboutText(path, text) });
      }
      const folder = `${path.replace(/\/$/, '')}/`;
      const below = [...(view?.list(folder.slice(0, -1)) ?? []), ...shipped().keys()];
      const files = [...new Set(below)].filter((p) => p.startsWith(folder) && kindOf(p) !== null).sort();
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
    handle(t, { query: { path, limit = DEFAULT_LIMIT } }) {
      let room = MOST_SHOWN;
      const commits = changesOf(t, path, Number(limit)).map((change) => {
        const shown = lookAt(o.home(), t, change, path.replace(/\/$/, ''), Math.min(room, MOST_OF_ONE));
        room -= (shown.diff?.length ?? 0) + (shown.back?.length ?? 0);
        return { ...change, ...shown };
      });
      return ok({ commits: commits as unknown as Json[] });
    },
  });

  mount<RouteInput<HomeRevertRequest>, FileEditAnswer>('POST /home/revert', {
    handle: (t, { body }, c) => ok(o.ends.revert(t, body.commit, { kind: 'owner', deviceId: c.deviceId })),
  });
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

/** What a history shows in whole, and what one change of it does. */
const MOST_SHOWN = 1_000_000;
const MOST_OF_ONE = 100_000;

interface Shown {
  /** What it changed, of the files that were asked for. Not there when it is too long to be shown. */
  diff?: string;
  /** What taking it back would change now, in every file. Not there when that cannot be done, or not be shown. */
  back?: string;
  /** Why it cannot be taken back: a later change touched the same lines, it was done already, or it is the first. */
  stays?: 'later' | 'done' | 'first';
}

function lookAt(home: HomeRepo, r: Reader, change: LoggedChange, path: string, room: number): Shown {
  const { before, after } = home.sides(r, change.changeId);
  const diff = change.paths
    .filter((p) => p === path || p.startsWith(`${path}/`))
    .map((p) => diffOf(p, before?.read(p) ?? null, after.read(p)))
    .join('\n');
  const shown: Shown = diff.length > room ? {} : { diff };
  if (before === null) return { ...shown, stays: 'first' };
  try {
    const now = home.view(r);
    const back = home
      .inverse(r, change.changeId)
      .files.map((f) => diffOf(f.path, now?.read(f.path) ?? null, f.text))
      .join('\n');
    return back.length > room - (shown.diff?.length ?? 0) ? shown : { ...shown, back };
  } catch (e) {
    if (!(e instanceof XinuError) || e.code !== 'conflict') throw e;
    return { ...shown, stays: e.details?.['path'] === undefined ? 'done' : 'later' };
  }
}
