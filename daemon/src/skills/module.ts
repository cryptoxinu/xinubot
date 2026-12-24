import { join } from 'node:path';
import { putNotice } from '../engine/health.ts';
import { XinuError } from '../errors.ts';
import type { DaemonModule } from '../host.ts';
import { onPolicyChange, onPolicyConfirm, registerFacts } from '../policy/index.ts';
import { promptPart } from '../prompt/parts.ts';
import type { Store } from '../store/index.ts';
import { skillAdminTool } from '../tools/skill/skill-admin.ts';
import { skillTool } from '../tools/skill/skill.ts';
import { type DiskSkills, builtinSkills, externalSkills } from './disk-source.ts';
import { hintText, newsSince, ownWords, sinceOf } from './hints.ts';
import { Library, MAX_OWN } from './library.ts';
import { SKILL_KEY, checkSetting, lineOf } from './settings.ts';
import { NONE } from './types.ts';

export interface SkillsOptions {
  /** The data folder. */
  folder: string;
  /** The skills that ship. A test gives others. */
  builtin?: DiskSkills;
}

/** Written ways of doing things: found by the words of the owner, loaded when they fit, and giving no right to anything. */
export function skillsModule(o: SkillsOptions): DaemonModule {
  let library: Library | null = null;
  return {
    name: 'skills',
    core: false,
    requires: ['toolRegistry', 'homeRepo', 'policy', 'workspace'],
    wire(h) {
      const store = (): Store => h.store;
      const made = new Library({
        ...{ store, clock: h.clock, home: () => h.port('homeRepo'), workspaces: () => h.port('workspace') },
        ...{ builtin: o.builtin ?? builtinSkills(), external: externalSkills(join(o.folder, 'extensions')) },
        tell(t, { qualifiedName }, runId) {
          const thread = t.prepare('SELECT thread_id FROM runs WHERE id = ?').get([runId])?.['thread_id'];
          putNotice(t, {
            code: 'skill_changed',
            text: `The skill ${qualifiedName} is off: its files are not those that you allowed.`,
            ...(thread === undefined ? {} : { threadId: String(thread) }),
          });
        },
      });
      library = made;
      h.provide('skills', made);

      const tools = [
        skillTool({
          ...{ library: made, store },
          hasTool: (name) =>
            name.startsWith('mcp:') ||
            h
              .port('toolRegistry')
              .all()
              .some((t) => t.name === name),
        }),
        skillAdminTool({ library: made }),
      ];
      h.extend('toolRegistry', (r) => tools.forEach((t) => r.register(t)));
      for (const { name } of tools) registerFacts(name, '*', []);

      onPolicyChange('thing_setting', { check: (_, i) => checkSetting(i.key, i.value) }, SKILL_KEY);
      onPolicyConfirm('thing_setting', SKILL_KEY, () => undefined);
      h.extend('homeRepo', (home) =>
        home.onChange((t, _, { commit, paths }) => {
          const bots = new Set(paths.flatMap((p) => /^bots\/([^/]+)\/skills\//.exec(p)?.[1] ?? []));
          for (const bot of bots) {
            const now = made.ownOn(t, bot, 'after', commit);
            if (now > MAX_OWN && now > made.ownOn(t, bot, 'before', commit))
              throw new XinuError(
                'invalid_argument',
                `a bot has at most ${MAX_OWN} skills of its own that are on`,
              );
          }
        }),
      );

      const ready = (): Promise<unknown> => h.need('skills');
      promptPart(
        'indexes',
        async (bot, space) => {
          await ready();
          return { skills: await made.index(bot, space) };
        },
        ['skills'],
      );
      promptPart(
        'volatile',
        async ({ runId, input }) => {
          await ready();
          const { run, since } = h.store.readTx((r) => ({
            run: r.prepare('SELECT bot, space FROM runs WHERE id = ?').get([runId]),
            since: sinceOf(r, runId),
          }));
          const [bot, space] = [String(run?.['bot']), String(run?.['space'])];
          const found = await made.find(bot, space, ownWords(input));
          const settings = made.settings();
          const on = (await made.listFor(bot, space)).filter((s) => s.onlyByName !== true);
          const news =
            since === null
              ? { changed: [], gone: [] }
              : h.store.readTx((r) =>
                  newsSince(r, {
                    ...{ bot, since, settings },
                    on: on.map((s) => ({ ...s, line: lineOf(s, settings) })),
                  }),
                );
          // Names, and lines that the owner or we have written: nothing in them is somebody else's.
          return { skills: hintText(found, news), labels: NONE };
        },
        ['skills'],
      );
    },
    async work(h) {
      await h.need('bots');
      await library?.pin();
    },
  };
}
