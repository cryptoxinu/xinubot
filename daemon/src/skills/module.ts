import { join } from 'node:path';
import { registerTodayPart } from '../attention/today-parts.ts';
import { noticeThread, putNotice } from '../engine/health.ts';
import { registerSystemJob } from '../engine/module.ts';
import { dayOf, ownerZone } from '../engine/zone.ts';
import type { DaemonModule } from '../host.ts';
import { onPolicyChange, onPolicyConfirm, registerFacts } from '../policy/index.ts';
import { putSkillSetting } from '../policy/skill-items.ts';
import { promptPart } from '../prompt/parts.ts';
import type { Prefix } from '../prompt/types.ts';
import { idMaker } from '../ids.ts';
import { LEARN_LOOP } from '../scheduler/offer.ts';
import { registerGate } from '../scheduler/registries.ts';
import type { Store } from '../store/index.ts';
import { callParts } from '../tasks/teach/call-parts.ts';
import { developerTools } from '../tools/shell/developer.ts';
import { sha256 } from '../tools/files/hash.ts';
import { registerBuilder } from '../tools/not-yet.ts';
import { Tools } from '../tools/registry.ts';
import { skillAdminTool } from '../tools/skill/skill-admin.ts';
import { isGone } from '../runtime/context.ts';
import { skillTool } from '../tools/skill/skill.ts';
import { readJson } from '../tools/stored.ts';
import { type DiskSkills, builtinSkills, externalSkills } from './disk-source.ts';
import { SKILL_FILE, scriptsIn } from './folder.ts';
import { type News, hintText, lacksLine, newsOf, ownWords, sessionOf, touchedSince } from './hints.ts';
import { type Listed, readIndex } from './index-text.ts';
import { type Sceptic, sceptic } from './learn/challenge.ts';
import { Learning } from './learn/learning.ts';
import { learntOf } from './learn/history.ts';
import { LEARN_GATE } from './learn/loop.ts';
import { Library } from './library.ts';
import { SkillProposals } from './proposing.ts';
import { ALLOWED, allowedScripts, hasPlainName, scriptKey } from './scripts.ts';
import { SKILL_KEY, lineOf, settingsOf } from './settings.ts';
import type {} from './similar.ts';
import { lacking } from './tools-here.ts';
import { SandboxTrials, type Trials } from './trial.ts';
import { taskFile } from '../tasks/teach/files.ts';
import { NONE } from './types.ts';
import { filesAt, isOffered, skillFolders, vouching } from './vouch.ts';

const NO_NEWS: News = { changed: [], gone: [] };

export interface SkillsOptions {
  /** The data folder. */
  folder: string;
  /** The skills that ship. A test gives others. */
  builtin?: DiskSkills;
  /** What tries a script of a proposal. A test gives another. */
  trials?: Trials;
  /** What argues against a proposal of the weekly look back. A test gives another. */
  sceptic?: Sceptic;
}

/** Written ways of doing things: found by the words of the owner, loaded when they fit, and giving no right to anything. */
export function skillsModule(o: SkillsOptions): DaemonModule {
  let library: Library | null = null;
  return {
    name: 'skills',
    core: false,
    requires: ['toolRegistry', 'homeRepo', 'policy'],
    wants: ['workspace', 'taskSettingsChanged'],
    wire(h) {
      const store = (): Store => h.store;
      const made = new Library({
        ...{ store, clock: h.clock, home: () => h.port('homeRepo'), workspaces: () => h.port('workspace') },
        ...{ builtin: o.builtin ?? builtinSkills(), external: externalSkills(join(o.folder, 'extensions')) },
        worksIn: (r, bot) => h.port('roster').find(r, bot)?.rights.spaces ?? null,
        tell(t, { qualifiedName, spaces }, runId) {
          const run =
            runId === null ? undefined : t.prepare('SELECT thread_id FROM runs WHERE id = ?').get([runId]);
          const text = `The skill ${qualifiedName} is off: its files are not those that you allowed.`;
          // After a new start it is seen again, and the owner may have the card still before them.
          const open =
            "SELECT 1 FROM cards WHERE kind = 'notice' AND state = 'open' AND json_extract(body, '$.text') = ?";
          if (t.prepare(open).get([text]) !== undefined) return true;
          // Its name belongs into the chats of its spaces, wherever it was first seen.
          const threadId =
            run === undefined
              ? noticeThread(t, spaces.length === 0 ? undefined : spaces)
              : String(run['thread_id']);
          if (threadId === null) return false;
          const labels = { ...NONE, spaces: spaces.length === 1 ? [...spaces] : [] };
          return putNotice(t, { code: 'skill_changed', text, threadId, labels }) !== null;
        },
        similar: () => h.optional('similar'),
        bots: () =>
          h.store.readTx((r) =>
            h
              .port('roster')
              .all(r)
              .flatMap((b) => (b.state === 'active' ? [b.slug] : [])),
          ),
        failed: (e) => h.log.error('skills.similar', e),
      });
      library = made;
      // Behind the transaction that asks for it, and once for all that it changes.
      let waits = false;
      const learnSoon = (): void => {
        if (waits) return;
        waits = true;
        h.clock.setTimer(0, () => {
          waits = false;
          made.learn({ soon: true }).catch((e: unknown) => h.log.error('skills.learn', e));
        });
      };
      h.provide('skills', made);

      const newId = idMaker(h.clock);
      const learning = new Learning({
        ...{ store, clock: h.clock, log: () => h.log, newId, home: () => h.port('homeRepo') },
        ...{ roster: () => h.port('roster'), automations: () => h.optional('automations') },
        firstCost: () => h.optional('firstCost'),
      });
      h.provide('learning', learning);
      h.provide('offerRefused', (t, id) => {
        if (id.slug === LEARN_LOOP) learning.refusedOffer(t, id.bot);
      });
      registerGate(LEARN_GATE, async (i) => {
        await h.need('bots');
        return learning.gate(i);
      });
      registerSystemJob('learn.collect', 'weekly@sun@02:30', async () => {
        await h.need('bots');
        await learning.weekly();
      });
      registerTodayPart('learn.offer', 'prepared', (r, space) => learning.rows(r, space));

      const proposing = new SkillProposals({
        ...{ store, clock: h.clock, library: made, home: () => h.port('homeRepo') },
        ...{ roster: () => h.port('roster'), labels: () => h.port('labels') },
        proposals: () => h.port('proposals'),
        trials:
          o.trials ??
          new SandboxTrials({
            async sandbox() {
              await h.need('core-shell');
              return h.optional('sandbox');
            },
            ...{ folder: join(o.folder, 'workspaces', '.trials'), developer: developerTools() },
            newId,
          }),
        sceptic: o.sceptic ?? sceptic(callParts(h, 'background'), (fn) => h.store.readTx(fn)),
        refused: (t, evidence, pattern) => learning.refusedProposal(t, evidence, pattern),
      });
      h.provide('skillApplier', proposing);

      const tools = [
        skillTool({
          library: made,
          tasks: () => h.optional('tasks'),
          isTask: (bot, name, origin) =>
            h.store.readTx(
              (r) =>
                h
                  .port('homeRepo')
                  .view(r)
                  ?.read(origin === 'shared' ? 'skills/' + name + '/task.json' : taskFile(bot, name)) ?? null,
            ) !== null,
          lacking: (names, ctx) => lacking({ tools: new Tools(), store }, names, ctx),
        }),
        skillAdminTool({
          ...{ library: made, proposals: proposing, learning },
          learned: ({ bot, space }) =>
            store()
              .readTx((r) => learntOf(r, h.port('homeRepo'), bot, [space]))
              // Where it is from can be a word of somebody else, and the owner reads that in the app.
              .map(({ at, title, what, way }) => ({
                title,
                what,
                way,
                on: dayOf(at, h.store.readTx(ownerZone)).name,
              })),
        }),
      ];
      h.extend('toolRegistry', (r) => tools.forEach((t) => r.register(t)));
      registerBuilder('skill');
      for (const { name } of tools) registerFacts(name, '*', []);

      onPolicyChange('thing_setting', { check: (t, i, all) => made.checkChange(t, i, all) }, SKILL_KEY);
      onPolicyConfirm('thing_setting', SKILL_KEY, (t) => {
        learnSoon();
        h.optional('taskSettingsChanged')?.(t);
      });
      h.extend('homeRepo', (home) =>
        home.onChange((t, change, { commit, paths }) => {
          const { before: was, after: is } = home.sides(t, commit);
          const settings = settingsOf(t);
          const bots = new Set(paths.flatMap((p) => /^bots\/([^/]+)\/skills\//.exec(p)?.[1] ?? []));
          if (paths.some((p) => /^(?:bots\/[^/]+\/)?skills\//.test(p))) learnSoon();
          for (const bot of bots) made.requireRoom(t, bot, { was, is, before: settings, after: settings });
          proposing.lapseStale(
            t,
            skillFolders(paths).map((s) => s.folder),
            change.proposalId,
          );
          const { signed, actor } = change;
          if (signed?.diff === undefined || actor.kind !== 'owner') return;
          for (const skill of skillFolders(paths)) {
            const files = filesAt(is, skill.folder);
            const allowed = allowedScripts(t);
            for (const path of scriptsIn(files).filter(hasPlainName)) {
              const key = scriptKey(skill.key, path, sha256(files.get(path) ?? new Uint8Array()));
              if (allowed.has(key) || !isOffered(signed.diff, key, ALLOWED)) continue;
              const at = { id: `${key}:${commit}`, at: h.clock.now(), deviceId: actor.deviceId };
              putSkillSetting(t, { key, value: ALLOWED }, { ...at, signed });
            }
            const value = files.has(SKILL_FILE) ? vouching(skill, files, settings) : null;
            if (value === null || !isOffered(signed.diff, skill.key, value)) continue;
            const at = { id: `skill:${commit}:${skill.name}`, at: h.clock.now(), deviceId: actor.deviceId };
            putSkillSetting(t, { key: skill.key, value }, { ...at, signed });
          }
        }),
      );

      async function newsFor(
        bot: string,
        space: string,
        { since, frozen }: { since: number; frozen: Listed },
      ): Promise<News> {
        const settings = made.settings();
        const on = (await made.listFor(bot, space)).filter((s) => s.onlyByName !== true);
        return newsOf(
          frozen,
          on.map((s) => ({ ...s, line: lineOf(s, settings) })),
          h.store.readTx((r) => touchedSince(r, bot, since)),
        );
      }

      /** The index that a conversation began with. Null: it was purged, and the next run begins with a new one. */
      const frozenIn = async (prefix: string): Promise<Listed | null> => {
        const kept = await readJson<Prefix>(h.port('blobs'), prefix).catch((e: unknown) => {
          if (isGone(e)) return null;
          throw e;
        });
        return kept === null ? null : readIndex(kept.system.map((s) => s.text).join('\n\n'));
      };

      const ready = (): Promise<unknown> => h.need('skills');
      promptPart(
        'indexes',
        async (bot, space) => {
          await ready();
          // As beside a message: names, and lines of the owner or of ours. One that says nothing counts as a stranger's.
          return { skills: await made.index(bot, space), labels: NONE };
        },
        ['skills'],
      );
      promptPart(
        'volatile',
        async ({ runId, input }) => {
          await ready();
          const { run, session } = h.store.readTx((r) => ({
            run: r.prepare('SELECT bot, space FROM runs WHERE id = ?').get([runId]),
            session: sessionOf(r, runId),
          }));
          const [bot, space] = [String(run?.['bot']), String(run?.['space'])];
          const frozen = session === null ? null : await frozenIn(session.prefix);
          const { found, others } = await made.hear(
            ...([bot, space, ownWords(input)] as const),
            (name) => frozen !== null && lacksLine(frozen, name),
          );
          const news =
            session === null || frozen === null
              ? NO_NEWS
              : await newsFor(bot, space, { since: session.since, frozen });
          // Names, and lines that the owner or we have written: nothing in them is somebody else's.
          return { skills: hintText(found, news, others), labels: NONE };
        },
        ['skills'],
      );
    },
    async work(h) {
      await h.need('bots');
      await library?.pin();
      await library?.learn({ soon: false });
    },
  };
}
