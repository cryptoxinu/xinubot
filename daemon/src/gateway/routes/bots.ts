import type {
  ArchiveAnswer,
  ArchiveRequest,
  BotRemoveAnswer,
  BotRemoveRequest,
  BotsAnswer,
  FileEditAnswer,
  FileEditRequest,
  Json,
} from '@xinu/proto';
import type { Edits } from '../../bots/edits.ts';
import type { Ends, Knowledge } from '../../bots/ends.ts';
import { type FileWords, type SealedFile, asSealed } from '../../bots/file-words.ts';
import { kindOf } from '../../bots/home-paths.ts';
import { recordOf } from '../../bots/roster.ts';
import type { Roster } from '../../bots/roster.ts';
import type { HomeRepo } from '../../bots/home-repo.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { BotModels } from '../../runtime/planner.ts';
import { type RouteInput, mount } from '../../routes.ts';
import { Visibility, hidden } from '../private.ts';
import type { Store, Tx } from '../../store/index.ts';

export interface BotRoutes {
  store: () => Store;
  home: () => HomeRepo;
  roster: Roster;
  edits: Edits;
  ends: Ends;
  models: BotModels;
  knowledge: () => Knowledge | null;
  /** What takes a value out of a file that the owner writes. */
  words: () => FileWords | null;
}
const ok = <R>(response: R): { status: number; response: R } => ({ status: 200, response });

/** The bots of the owner: who they are, their files, and how one is put away or removed. */
export function mountBots(o: BotRoutes): void {
  mount<RouteInput, BotsAnswer>('GET /bots', {
    handle: (t) => ok({ bots: o.roster.list(t) }),
  });

  mount<RouteInput, Json>('GET /bots/{slug}', {
    handle(t, { params }, c) {
      const slug = params['slug'] ?? '';
      const bot = o.roster.find(t, slug);
      if (bot === null) throw new XinuError('not_found', 'no such bot');
      const view = o.home().view(t);
      const seen = new Visibility(t, c.deviceId);
      const files = (view?.list(`bots/${slug}`) ?? [])
        .filter((path) => seen.file(path))
        .map((path) => ({ path, commit: o.home().lastChange(t, path)?.commit ?? '' }));
      const { rights, file } = bot;
      const models = Object.fromEntries(rights.spaces.map((s) => [s, o.models.of(slug, s)]));
      return ok({
        ...{ bot: recordOf(bot), role: file?.role ?? '', rights, models, files },
        text: view?.read(`bots/${slug}/BOT.yaml`) ?? '',
        pending: pendingOf(t, slug, seen),
        counts: countsOf(t, slug, c.deviceId),
      } as unknown as Json);
    },
  });

  mount<RouteInput<FileEditRequest>, FileEditAnswer>('POST /bots/{slug}/files', {
    prepare: ({ params, body }) => sealed(o, { path: pathOf(params, body), text: body.text }),
    undo: (prepared) => o.words()?.undo(prepared as SealedFile | undefined),
    handle: (t, { params, body }, c, prepared) =>
      editFile(o, t, { ...body, path: pathOf(params, body) }, c.deviceId, prepared),
  });

  mount<RouteInput<ArchiveRequest>, ArchiveAnswer>('POST /bots/{slug}/archive', {
    handle(t, { params, body }, c) {
      const actor = { kind: 'owner', deviceId: c.deviceId } as const;
      const { commit, changeId } = o.ends.archive(t, params['slug'] ?? '', body.archived, actor);
      return ok({ commit, changeId });
    },
  });

  type Shared = { shared: number; proposed: number };
  mount<RouteInput<BotRemoveRequest>, BotRemoveAnswer>('DELETE /bots/{slug}', {
    /** First what the others keep. It can be done again, so a crash after it costs nothing. */
    async prepare({ params, body }): Promise<Shared> {
      const slug = params['slug'] ?? '';
      const total = { shared: 0, proposed: 0 };
      const { rights } = o.store().readTx((r) => o.ends.mayLeave(r, slug));
      const knowledge = body.keepKnowledge ? o.knowledge() : null;
      for (const space of knowledge === null ? [] : rights.spaces) {
        const { shared = 0, proposed = 0 } = (await knowledge?.share(slug, space)) ?? {};
        total.shared += shared;
        total.proposed += proposed;
      }
      return total;
    },
    handle(t, { params }, c, prepared) {
      const actor = { kind: 'owner', deviceId: c.deviceId } as const;
      const { commit, changeId } = o.ends.remove(t, params['slug'] ?? '', actor);
      return ok({ commit, changeId, ...(prepared as Shared) });
    },
  });
}

/** A file of the bot that the route names. */
function pathOf(params: Readonly<Record<string, string>>, { path }: FileEditRequest): string {
  const root = `bots/${params['slug'] ?? ''}/`;
  const whole = path.startsWith('bots/') ? path : root + path;
  if (!whole.startsWith(root))
    throw new XinuError('invalid_argument', 'this is a file of another bot', { field: 'path' });
  return whole;
}

/** Before the transaction of an edit: takes its values out and has them sealed. */
export async function sealed(
  { words }: Pick<BotRoutes, 'words'>,
  { path, text }: { path: string; text: string | null },
): Promise<SealedFile | undefined> {
  return text === null || kindOf(path) === null ? undefined : words()?.take({ path, text });
}

/** An edit of the owner on a route. */
export function editFile(
  o: Pick<BotRoutes, 'edits' | 'words'>,
  t: Tx,
  { path, text, baseCommit }: Pick<FileEditRequest, 'path' | 'text' | 'baseCommit'>,
  deviceId: string,
  prepared: unknown,
): { status: number; response: FileEditAnswer; blind: boolean } {
  if (path.startsWith('rules/'))
    throw new XinuError('invalid_argument', 'a rule changes as a change of the policy', {
      ...{ field: 'path', route: 'POST /policy/pending' },
    });
  if (!new Visibility(t, deviceId).file(path)) return hidden('file');
  o.edits.requireBase(t, path, baseCommit);
  const file = prepared as SealedFile | undefined;
  o.words()?.write(t, file);
  const response = o.edits.apply(t, {
    ...{ verb: 'edit', files: [asSealed({ path, text }, file)], origin: 'owner' },
    actor: { kind: 'owner', deviceId },
  });
  return { status: 200, response, blind: file?.holds === true };
}

/** What waits for the owner and is about this bot, oldest first. */
const pendingOf = (
  r: Reader,
  slug: string,
  seen: Visibility,
): { id: string; kind: string; target: string }[] =>
  r
    .prepare(
      `SELECT id, kind, target FROM proposals WHERE state = 'open'
         AND (target LIKE 'bots/' || ?1 || '/%' OR (kind = 'rule' AND instr(diff, 'bot_permission ' || ?1 || '.') > 0))
       ORDER BY id`,
    )
    .all([slug])
    .filter((p) => seen.shows('proposalId', String(p['id'])))
    .map((p) => ({ id: String(p['id']), kind: String(p['kind']), target: String(p['target']) }));

/** What removing it would leave without a bot (rule 32). What is private to another device is not counted either. */
function countsOf(
  r: Reader,
  slug: string,
  deviceId: string,
): { facts: number; automations: number; threads: number } {
  const count = (sql: string, ...also: string[]): number =>
    Number(r.prepare(sql).get([slug, ...also])?.['n']);
  return {
    facts: count("SELECT count(*) AS n FROM facts WHERE scope GLOB 'bot:' || ? || '@*' AND valid_to IS NULL"),
    automations: count(
      `SELECT count(*) AS n FROM automations a WHERE bot = ? AND NOT EXISTS (
         SELECT 1 FROM threads h WHERE h.id IN (a.origin_thread, a.thread_id) AND h.private_to <> ?)`,
      deviceId,
    ),
    threads: count(
      'SELECT count(*) AS n FROM threads WHERE bot = ? AND (private_to IS NULL OR private_to = ?)',
      deviceId,
    ),
  };
}
