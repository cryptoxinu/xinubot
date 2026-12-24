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
import { recordOf } from '../../bots/roster.ts';
import type { Roster } from '../../bots/roster.ts';
import type { HomeRepo } from '../../bots/home-repo.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { BotModels } from '../../runtime/planner.ts';
import { type RouteInput, mount } from '../../routes.ts';
import { Visibility } from '../private.ts';
import type { Store } from '../../store/index.ts';

export interface BotRoutes {
  store: () => Store;
  home: () => HomeRepo;
  roster: Roster;
  edits: Edits;
  ends: Ends;
  models: BotModels;
  knowledge: () => Knowledge | null;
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
      const files = (view?.list(`bots/${slug}`) ?? []).map((path) => ({
        path,
        commit: o.home().lastChange(t, path)?.commit ?? '',
      }));
      const { rights, file } = bot;
      const models = Object.fromEntries(rights.spaces.map((s) => [s, o.models.of(slug, s)]));
      return ok({
        ...{ bot: recordOf(bot), role: file?.role ?? '', rights, models, files },
        text: view?.read(`bots/${slug}/BOT.yaml`) ?? '',
        ...{ pending: pendingOf(t, slug, new Visibility(t, c.deviceId)), counts: countsOf(t, slug) },
      } as unknown as Json);
    },
  });

  mount<RouteInput<FileEditRequest>, FileEditAnswer>('POST /bots/{slug}/files', {
    handle(t, { params, body }, c) {
      const root = `bots/${params['slug'] ?? ''}/`;
      const path = body.path.startsWith('bots/') ? body.path : root + body.path;
      if (!path.startsWith(root))
        throw new XinuError('invalid_argument', 'this is a file of another bot', { field: 'path' });
      return ok(editFile(o, t, { ...body, path }, c.deviceId));
    },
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

/** An edit of the owner on a route. */
export function editFile(
  o: Pick<BotRoutes, 'edits'>,
  t: Parameters<Edits['apply']>[0],
  { path, text, baseCommit }: Pick<FileEditRequest, 'path' | 'text' | 'baseCommit'>,
  deviceId: string,
): FileEditAnswer {
  if (path.startsWith('rules/'))
    throw new XinuError('invalid_argument', 'a rule changes as a change of the policy', {
      ...{ field: 'path', route: 'POST /policy/pending' },
    });
  o.edits.requireBase(t, path, baseCommit);
  return o.edits.apply(t, {
    ...{ verb: 'edit', files: [{ path, text }], origin: 'owner' },
    actor: { kind: 'owner', deviceId },
  });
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

/** What removing it would leave without a bot (rule 32). */
function countsOf(r: Reader, slug: string): { facts: number; automations: number; threads: number } {
  const count = (sql: string): number => Number(r.prepare(sql).get([slug])?.['n']);
  return {
    facts: count("SELECT count(*) AS n FROM facts WHERE scope GLOB 'bot:' || ? || '@*' AND valid_to IS NULL"),
    automations: count('SELECT count(*) AS n FROM automations WHERE bot = ?'),
    threads: count('SELECT count(*) AS n FROM threads WHERE bot = ?'),
  };
}
