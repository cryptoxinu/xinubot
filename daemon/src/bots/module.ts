import { join } from 'node:path';
import type { ProposalRecord } from '@xinu/proto';
import { HealthReports } from '../engine/health.ts';
import { markCancelled } from '../engine/fence.ts';
import { registerSystemJob } from '../engine/registry.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { findServer, isInForce } from '../mcp/rows.ts';
import { onNoticeAction } from '../gateway/mount.ts';
import { Owners } from '../gateway/owners.ts';
import { mountBotPictures } from '../gateway/routes/bot-pictures.ts';
import { mountBotShare } from '../gateway/routes/bot-share.ts';
import { mountBots } from '../gateway/routes/bots.ts';
import { mountHome } from '../gateway/routes/home.ts';
import { mountImports } from '../gateway/routes/imports.ts';
import { mountNewBots } from '../gateway/routes/new-bot.ts';
import { mountProposals } from '../gateway/routes/proposals.ts';
import type { DaemonModule, Host, Try } from '../host.ts';
import { idMaker } from '../ids.ts';
import { pictureDesk } from '../pictures/desk.ts';
import { switchedOff } from '../routes.ts';
import type { DataDir } from '../store/datadir.ts';
import type { EventRow, Store, Tx } from '../store/index.ts';
import { BotUpdates, type StarterOf, shippedStarter } from '../shipped/bots.ts';
import { owedHolds } from '../scheduler/holds-owed.ts';
import { stopLeft } from '../scheduler/left-behind.ts';
import { requireNoValue } from '../vault/file-text.ts';
import { botAdmin, registerBotAdminFacts } from '../tools/bot-admin/index.ts';
import { TASK_FORM } from '../tasks/share/out.ts';
import { pageOfFile } from '../tasks/share/page.ts';
import { registerFilePreview } from '../tools/files/previews.ts';
import { readBot } from './bot-file.ts';
import { applierOfBots } from './bot-proposals.ts';
import { askForAudiences } from './designer/audience.ts';
import { type DraftParts, draftPreview } from './designer/draft.ts';
import { onlyTheNewest } from './designer/newer.ts';
import { openTalk, tellSilence } from './designer/opening.ts';
import { FREE_DISK, freeAt } from './disk-room.ts';
import { takeBackBots } from './disowned.ts';
import { Edits } from './edits.ts';
import { Ends } from './ends.ts';
import { applierOfFiles, lapseStale } from './file-proposals.ts';
import { homeWords } from './home-words.ts';
import { type Check, Home, type HomeFile } from './home-repo.ts';
import { ImportLists } from './import/list.ts';
import { recipeImporter } from './import/recipe.ts';
import { Imports } from './import/registry.ts';
import { type Makers, onBotCreated } from './new-bot.ts';
import { OutsideEdits } from './outside-edits.ts';
import { showPictures } from './picture-disk.ts';
import { changePicture, reconcilePictures } from './picture-refs.ts';
import { modelsOf, promptParts } from './prompt.ts';
import { ProposalQueue } from './proposals.ts';
import { putAwayAgain } from './put-away.ts';
import { RECIPE_FORM } from './recipe.ts';
import { RightsChange } from './rights-change.ts';
import { Roster } from './roster.ts';
import { requireRoom } from './rules-text.ts';
import { BOT_PICTURE, forgetNotices, takeBack } from './said-picture.ts';
import { seed } from './seed.ts';
import { SpaceContexts } from './space-context.ts';
import { readProviders, readSharing } from './space-files.ts';

/** `state_reason` of a run whose bot is this by now. Of one at work, the space of the run is not its own any more. */
const ENDS_AS = {
  ...{ active: 'left_space', archived: 'archived', invalid: 'bot_invalid', removed: 'bot_removed' },
} as const;

/** A file is good when its reader takes it. */
const readBy =
  (read: (text: string) => unknown): Check =>
  (_, text) => {
    try {
      read(text);
      return { ok: true };
    } catch (e) {
      if (e instanceof XinuError) return { ok: false, reason: e.message };
      throw e;
    }
  };

export interface BotsOptions {
  dir: DataDir;
  /** The bytes that are free where a folder is. A test says another number. */
  free?: (folder: string) => number;
  /** The version of this program, as Xinu Host says it. */
  version: () => string;
  /** The starters of this build. A test says others, as if it were a later one. */
  starterOf?: StarterOf;
}

/** The bots, the spaces they work in, and `home/`, where the owner reads and changes both. */
export function botsModule(o: BotsOptions): DaemonModule {
  let parts: ReturnType<typeof build> | null = null;
  const built = (): ReturnType<typeof build> => {
    if (parts === null) throw new Error('the module of the bots is not wired');
    return parts;
  };
  return {
    name: 'bots',
    core: true,
    requires: ['policyChanges', 'grants', 'ownerAuthority', 'toolRegistry', 'labels', 'engine', 'blobs'],
    wants: ['skillApplier', 'automationApplier', 'holds', 'workspace'],
    wire(h) {
      parts = build(h, o);
    },
    work: (h, attempt) => built().work(h.store, attempt),
    stop() {
      parts?.stop();
      return Promise.resolve();
    },
  };
}

function build(h: Host, { dir, free = freeAt, version, starterOf = shippedStarter }: BotsOptions) {
  const { clock } = h;
  const store = (): Store => h.store;
  const newId = idMaker(clock);
  const log = () => h.log;
  const blobs = () => h.port('blobs');
  const redactor = () => h.port('redactor');
  const fileWords = () => h.optional('fileWords');
  const root = join(dir.root, 'home');

  const home = new Home({ store, clock, newId, root, room: () => free(dir.root) >= FREE_DISK });
  const repo = (): Home => home;
  const roster = new Roster(repo);
  const policy = () => h.port('policyChanges');
  const edits = new Edits({ home: repo, roster, policy, blobs, clock });
  const queue = new ProposalQueue({
    ...{ clock, newId, policy, blobs, redactor },
    authority: () => h.port('ownerAuthority'),
    inForce: (r, path) => home.view(r)?.read(path) ?? null,
  });
  const proposals = () => h.port('proposals');
  const makers: Makers = { home: repo, roster, clock, newId, version };
  const ends = new Ends({
    ...{ home: repo, roster, edits, policy, clock, newId },
    ...{ grants: () => h.port('grants'), lapse: (t, bot) => queue.lapseBot(t, bot) },
  });
  const tools = () => h.port('toolRegistry').all();
  const rights = new RightsChange({
    ...{ home: repo, roster, clock },
    isDeferred: (name) => tools().some((t) => t.name === name && t.load === 'deferred'),
    endRuns: stopRuns,
  });
  const outside = new OutsideEdits({
    ...{ store, home, roster, edits, proposals: queue, redactor, clock, log },
    words: fileWords,
  });
  const imports = new Imports({ store, blobs, redactor, clock, log, newId });
  const models = modelsOf({ store, roster });
  const health = new HealthReports();
  const system = { kind: 'system', job: 'copy' } as const;

  h.provide('homeRepo', home);
  h.provide('roster', roster);
  h.provide('botList', roster);
  h.provide('botModels', models);
  h.provide('spaceContext', new SpaceContexts(store, roster));
  h.provide('proposals', queue);
  h.provide('importers', imports);
  h.provide('outsideEdits', { look });
  h.provide(
    'botUpdates',
    new BotUpdates({
      ...{ store, home, roster, edits, proposals: queue, clock, log, version },
      recipe: starterOf,
    }),
  );

  h.provide(
    'homeWords',
    homeWords({
      ...{ store, home, proposals: queue },
      again: (t, file, kept) => outside.askAgain(t, file, kept),
    }),
  );

  home.addCheck('**', (path, text, inForce) => {
    requireNoValue(redactor(), path, text, inForce);
    return { ok: true };
  });
  home.addCheck('bots/*/corrections.md', (path, text, inForce, verb) => {
    // What was there before comes back whole, also a list from before there was a limit.
    if (verb !== 'revert') requireRoom(path, text, inForce ?? '');
    return { ok: true };
  });
  home.addCheck('bots/*/BOT.yaml', readBy(readBot));
  home.addCheck('spaces/*/sharing.yaml', readBy(readSharing));
  home.addCheck('spaces/*/providers.yaml', readBy(readProviders));
  h.extend('devices', (d) => {
    // The scheduler ends its private work, and holds what would begin again. A start without it does that later.
    const endPrivate = (t: Tx): void => {
      if (h.optional('holds') === null) stopLeft(t, { engine: () => h.port('engine') });
    };
    d.onRevoked((t, _, { approvalOnly, isDisowned = false }) => {
      stopRuns(t);
      if (!approvalOnly && !isDisowned) endPrivate(t);
    });
    const holds = () => h.optional('holds') ?? owedHolds(clock);
    d.onDisowned((t, gone) => {
      const lines = takeBackBots(t, { log, roster, ends, proposals: queue, holds }, gone);
      endPrivate(t);
      return lines;
    });
  });
  h.extend('updates', (u) =>
    u.onAgain('bots', async (slugs) => {
      await h.need('bots');
      h.store.tx((t) => {
        putAwayAgain(t, { roster, ends }, slugs);
      });
      try {
        home.show();
      } catch (e) {
        // It is done in the store, and the next commit or start brings the files along.
        h.log.error('home.show', e);
      }
    }),
  );
  home.onChange((t, change, { commit, paths, at }) => {
    const again = (x: Tx, file: HomeFile): void => outside.askAgain(x, file);
    lapseStale(t, { home, proposals: queue, again }, paths, change.proposalId);
    for (const path of paths) {
      const bot = /^bots\/([^/]+)\/BOT\.yaml$/.exec(path)?.[1];
      if (bot === undefined) continue;
      changePicture(t, blobs(), home, change, { slug: bot, path, commit, at });
      t.append({ type: 'bot.changed', payload: { bot, path, commit } });
      stopRuns(t);
    }
  });
  rights.register();
  for (const kind of ['soul', 'memory_file', 'home_edit'] as const)
    queue.addApplier(applierOfFiles(kind, { home: repo, edits }));
  const skills = applierOfFiles('skill', { home: repo, edits });
  queue.addApplier({
    kind: 'skill',
    // Whoever keeps the skills looks at the whole of one first, and switches one off without a file.
    // Without them nothing is taken over: the proposal stays open.
    apply: (t, p, accepted) => h.port('skillApplier').accept(t, p, accepted) ?? skills.apply(t, p, accepted),
    refused: (t, p) => h.optional('skillApplier')?.refused(t, p),
  });
  const files = applierOfFiles('automation', { home: repo, edits });
  queue.addApplier({
    kind: 'automation',
    // A version with its sheet is the scheduler's. Any other brings a file, which stays switched off.
    apply: (t, p, accepted) =>
      h.port('automationApplier').accept(t, p, accepted) ?? files.apply(t, p, accepted),
    refused: (t, p) => h.optional('automationApplier')?.refused(t, p),
    isCovered: (r, p) => h.optional('automationApplier')?.isCovered(r, p) ?? false,
  });
  for (const kind of ['bot', 'recipe'] as const) queue.addApplier(applierOfBots(kind, makers));
  imports.register(recipeImporter({ ...makers, store, blobs, repo: home, proposals }));
  // What the designer writes and shows, and what a new bot does first (L27).
  const draft: DraftParts = {
    ...{ repo: home, makers, tools },
    connects(r, server, space) {
      const there = findServer(r, server);
      return there !== null && there.space === space && isInForce(r, there);
    },
  };
  registerFilePreview(TASK_FORM, ({ data }) =>
    Promise.try(() => {
      const page = pageOfFile(new TextDecoder().decode(data));
      if (page === null)
        throw new XinuError(
          'invalid_argument',
          'this is no task as bot_admin.export saves it, so save it with that',
        );
      return page;
    }),
  );
  registerFilePreview(RECIPE_FORM, draftPreview({ ...draft, clock, read: (fn) => h.store.readTx(fn) }));
  onBotCreated((t, e) => {
    openTalk(t, { ...{ home: repo, roster, clock, newId }, labels: () => h.port('labels') }, e);
    askForAudiences(
      t,
      { ...{ home: repo, roster, proposals }, labels: (id) => h.port('labels').read(id).labels },
      e,
    );
  });
  tellSilence({ roster });
  onlyTheNewest({ signals: () => h.port('signals') });
  const owners = new Owners(() => h);
  h.extend('toolRegistry', (r) =>
    r.register(
      botAdmin({
        draft,
        async draw(blob) {
          if ((await owners.port('helper')) === null) throw switchedOff('helper');
          return pictureDesk(h, dir.blobs).desk.photo(blob);
        },
        ...{ ...makers, store, blobs, redactor, repo: home, edits, proposals, policy },
        ...{ labels: () => h.port('labels'), workspace: () => h.port('workspace') },
      }),
    ),
  );
  registerBotAdminFacts();
  onNoticeAction(BOT_PICTURE, (t, card, action, c) => {
    if (action !== 'undo') throw new XinuError('unsupported', 'there is nothing to raise');
    takeBack(t, card, (id) => ends.revert(t, id, { kind: 'owner', deviceId: c.deviceId }));
    return 'final';
  });
  promptParts({ store, home: repo, roster, models, tools, redactor, ready: () => h.need('bots') });
  const words = fileWords;
  mountBots({
    store,
    home: repo,
    roster,
    edits,
    ends,
    models,
    words,
    knowledge: () => h.optional('knowledge'),
  });
  mountBotPictures(h, dir.blobs);
  mountNewBots({ ...makers, repo, queue, blobs, agents: () => h.optional('modelChoice')?.agents ?? null });
  mountBotShare({ ...makers, repo, queue, redactor });
  mountHome({ home: repo, edits, ends, words });
  mountProposals({
    ...{ store, queue, words },
    heard: async () => h.optional('hostRules')?.heard(),
  });
  const lists = new ImportLists({ imports, queue, memory: () => h.port('oldMemory'), home: repo });
  mountImports({ imports, lists });
  registerSystemJob('bots.outside_edits', 'every@1m', () =>
    Promise.try(() => {
      if ((h.optional('presence')?.active().length ?? 0) > 0 || outside.isWaiting) return look();
    }),
  );

  /** What stands on the disk and is not in force. */
  async function look(): Promise<void> {
    await outside.look();
    store().tx((t) => {
      if (home.hasRemote())
        health.report(t, 'home', 'degraded', 'home/ has a git remote. Xinu Bot sends nothing to it.');
      else health.report(t, 'home', 'ok');
    });
  }

  /**
   * The runs that go on for a bot that is not at work any more, or in a space that it has left, and why they end. What such
   * a bot has asked for or split off ends too, also when the run that did so is over: nobody reads the answer.
   */
  function runsWithoutRight(r: Reader): { id: string; reason: string }[] {
    const bots = new Map(roster.all(r).map((b) => [b.slug, b]));
    const lost = (slug: unknown, space: unknown): string | null => {
      const bot = bots.get(String(slug));
      if (bot?.state === 'active' && bot.rights.spaces.includes(String(space))) return null;
      return ENDS_AS[bot?.state ?? 'removed'];
    };
    return r
      .prepare(
        `SELECT r.id, r.bot, r.space, r.link, p.bot AS by_bot, p.space AS by_space FROM runs r
         LEFT JOIN runs p ON p.id = r.parent_id WHERE r.state IN ('queued', 'running', 'needs_owner')`,
      )
      .all()
      .flatMap((x) => {
        const isPart = x['link'] === 'consult' || x['link'] === 'spawn';
        const reason =
          lost(x['bot'], x['space']) ??
          (isPart && lost(x['by_bot'], x['by_space']) !== null ? 'parent' : null);
        return reason === null ? [] : [{ id: String(x['id']), reason }];
      });
  }
  /** Together with the change: none of them starts anything more, whatever happens before `endRuns` has ended them. */
  function stopRuns(t: Tx): void {
    for (const { id, reason } of runsWithoutRight(t)) markCancelled(t, id, reason);
  }
  function endRuns(): void {
    for (const { id, reason } of store().readTx(runsWithoutRight)) h.port('engine').cancel(id, reason);
  }

  /** Follows each commit of the database, whoever made it. Each part is done again at the next start. */
  function saw(events: readonly EventRow[]): void {
    const has = (type: string): boolean => events.some((e) => e.type === type);
    const safely = (what: string, fn: () => void): void => {
      try {
        fn();
      } catch (e) {
        h.log.error(what, e);
      }
    };
    health.saw(events);
    if (has('purge.applied'))
      safely('bots.picture', () => {
        store().tx((t) => reconcilePictures(t, blobs()));
        showPictures(root, store(), blobs(), h.log);
      });
    if (has('home.changed')) safely('bots.show', () => home.show());
    // With a key ends what it signed, and a rule can say which keys count.
    if (has('bot.changed') || has('device.changed') || has('proposal.resolved')) safely('bots.runs', endRuns);
    if (has('account.changed')) safely('bots.copy', () => store().tx((t) => rights.copy(t, system)));
    for (const e of events) {
      if (e.type === 'bot.changed') {
        const { bot } = e.payload as { bot: string };
        safely('bots.picture', () => showPictures(root, store(), blobs(), h.log, bot));
      }
      if (e.type !== 'proposal.resolved') continue;
      const { id, state } = (e.payload as unknown as { proposal: ProposalRecord }).proposal;
      // Taken or not, the file on the disk says now what is in force. A lapsed one was changed again.
      if (state === 'accepted' || state === 'rejected')
        safely('bots.put_back', () => {
          const p = store().readTx((r) => queue.find(r, id));
          if (p?.kind === 'home_edit') outside.putBack(p);
        });
    }
  }

  let follows = false;
  return {
    async work(s: Store, attempt: Try): Promise<void> {
      if (!follows) s.onCommit((events) => (attempt.signal.aborted && !follows ? undefined : saw(events)));
      follows = true;
      home.show();
      s.tx((t: Tx) => {
        reconcilePictures(t, blobs());
        forgetNotices(t);
        seed(t, home, version());
        rights.copy(t, system);
        policy().offerAgain(t);
      });
      home.show();
      try {
        showPictures(root, s, blobs(), h.log);
      } catch (e) {
        h.log.error('bots.picture', e);
      }
      await look();
      endRuns();
      await imports.resume();
    },
    stop(): void {
      follows = false;
    },
  };
}
