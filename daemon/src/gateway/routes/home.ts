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
import { changesOf } from '../../bots/home-log.ts';
import { kindOf } from '../../bots/home-paths.ts';
import { XinuError } from '../../errors.ts';
import { type RouteInput, mount } from '../../routes.ts';
import type { SealedFile } from '../../bots/file-words.ts';
import { type BotRoutes, editFile, sealed } from './bots.ts';

const DEFAULT_LIMIT = 50;
const ok = <R>(response: R): { status: number; response: R } => ({ status: 200, response });

/** The files under `home/` as they are in force, their history, and one change taken back. */
export function mountHome(o: Pick<BotRoutes, 'home' | 'edits' | 'ends' | 'words'>): void {
  mount<RouteInput<unknown, HomeFileQuery>, HomeFile>('GET /home/file', {
    handle(t, { query: { path } }) {
      const text = kindOf(path) === null ? null : (o.home().view(t)?.read(path) ?? null);
      if (text === null) throw new XinuError('not_found', 'no such file');
      return ok({ path, text, commit: o.home().lastChange(t, path)?.commit ?? '' });
    },
  });

  mount<RouteInput<FileEditRequest>, FileEditAnswer>('POST /home/file', {
    prepare: ({ body }) => sealed(o, body),
    undo: (prepared) => o.words()?.undo(prepared as SealedFile | undefined),
    handle: (t, { body }, c, prepared) => editFile(o, t, body, c.deviceId, prepared),
  });

  mount<RouteInput<unknown, HomeHistoryQuery>, HomeHistory>('GET /home/history', {
    handle: (t, { query: { path, limit = DEFAULT_LIMIT } }) =>
      ok({ commits: changesOf(t, path, Number(limit)) as unknown as Json[] }),
  });

  mount<RouteInput<HomeRevertRequest>, FileEditAnswer>('POST /home/revert', {
    handle: (t, { body }, c) => ok(o.ends.revert(t, body.commit, { kind: 'owner', deviceId: c.deviceId })),
  });
}
