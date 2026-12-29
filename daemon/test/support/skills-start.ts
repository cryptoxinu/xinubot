import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';
import type { ApprovalDecision, Json, JsonObject, PolicyPendingAnswer } from '@xinu/proto';
import type { RunContext } from '../../src/engine/types.ts';
import { DiskSkills, builtinSkills } from '../../src/skills/disk-source.ts';
import { digestOf } from '../../src/skills/folder.ts';
import type { Library } from '../../src/skills/library.ts';
import { skillsModule } from '../../src/skills/module.ts';
import { coreToolsModule } from '../../src/tools/core-tools.ts';
import type { Similar } from '../../src/skills/similar.ts';
import type { Trials } from '../../src/skills/trial.ts';
import type { Called, DeferredSource } from '../../src/tools/types.ts';
import { wireTools } from '../../src/tools/wire.ts';
import { type BotsTest, botsStart } from './bots-start.ts';
import type { AtWork } from './engine-start.ts';
import { confirm } from './policy-changes.ts';
import { rest } from './engine-start.ts';

export type Files = Record<string, string>;
/** A `SKILL.md` with these lines more in its front matter. */
export const skillText = (
  name: string,
  description = `Does ${name}.`,
  body = 'Do it.\n',
  more = '',
): string => `---\nname: ${name}\ndescription: ${description}\n${more}---\n${body}`;
export const digestOfFiles = (files: Files): string =>
  digestOf(new Map(Object.entries(files).map(([path, text]) => [path, Buffer.from(text)])));

export interface SkillsTest extends BotsTest {
  library: Library;
  /** Saves the files of a skill as the owner does, below `at`, as `bots/ada/skills` or `skills`. */
  save(at: string, name: string, files?: Files): Promise<void>;
  /** Puts a skill where an import puts one, and gives its folder. */
  external(id: string, files: Files): string;
  /** Signs the setting of a skill. */
  set(key: string, value: Json): Promise<JsonObject>;
  stage(key: string, value: Json): Promise<PolicyPendingAnswer>;
  call(w: { ctx: RunContext }, tool: string, args: JsonObject): Promise<Called>;
  load(w: AtWork, name: string): Promise<Called>;
  /** The owner answers the last thing that this run asked leave for, and the call goes on. */
  answer(w: { ctx: RunContext }, decision?: ApprovalDecision): Promise<Called>;
  /** The run is taken up again, and gives what came of the call of that step. */
  goOn(w: { ctx: RunContext }, stepId: string): Promise<Called>;
}

const NO_TRIALS: Trials = { run: (_, path) => Promise.resolve({ path, trial: 'no_sandbox' }) };

/** The real policy, engine, bots, tools and skills with a phone that signs. `shipped`: the skills in place of ours. */
export async function skillsStart(
  t: TestContext,
  o: {
    shipped?: Record<string, Files> | 'real';
    source?: DeferredSource;
    similar?: Similar;
    /** What tries the scripts of a proposal. Without it none was tried, as where the sandbox does not hold. */
    trials?: Trials;
  } = {},
): Promise<SkillsTest> {
  const got: Partial<ReturnType<typeof wireTools>> = {};
  const places = join(tempFolder(t), 'shipped');
  mkdirSync(places);
  for (const [name, files] of Object.entries(o.shipped === 'real' ? {} : (o.shipped ?? {})))
    putFiles(join(places, name), files);
  const builtin = o.shipped === 'real' ? builtinSkills() : builtinSkills(places);
  const b = await botsStart(
    t,
    (h) => {
      Object.assign(got, wireTools(h));
      // Edits on the disk are looked for while somebody is there.
      const { source, similar } = o;
      if (source !== undefined) h.extend('toolRegistry', (r) => r.addSource(source));
      if (similar !== undefined) h.provide('similar', similar);
      h.provide('presence', {
        active: () => [{ deviceId: 'dev', canApprove: true, since: 0 }],
        connected: () => true,
      });
    },
    ({ root }) => [
      coreToolsModule({
        folder: root,
        toTrash: () => Promise.resolve(),
        quarantined: () => Promise.resolve(false),
      }),
      skillsModule({ folder: root, builtin, trials: o.trials ?? NO_TRIALS }),
    ],
  );
  if ((await b.f.host?.need('skills')) !== 'ready') throw new Error(b.f.lines.join('\n'));
  await rest();
  let calls = 0;
  const x = b as SkillsTest;
  Object.defineProperty(x, 'library', { get: () => b.port('skills') });
  x.save = async (at, name, files = { 'SKILL.md': skillText(name) }) => {
    for (const [path, text] of Object.entries(files)) await b.edit(`${at}/${name}/${path}`, text);
  };
  x.external = (id, files) => {
    const folder = join(b.f.dir.root, 'extensions', id, digestOfFiles(files));
    putFiles(folder, files);
    return folder;
  };
  x.stage = (key, value) =>
    b.route<PolicyPendingAnswer>('POST /policy/pending', {
      body: { items: [{ kind: 'thing_setting', key, value }] },
    });
  x.set = async (key, value) => confirm(b, await x.stage(key, value));
  x.call = (w, name, args) => {
    const { executor } = got;
    if (executor === undefined) throw new Error('not wired');
    return executor.call({ id: `call_${++calls}`, name, args }, w.ctx);
  };
  x.load = (w, name) =>
    x.call(w, 'tool_call', { op: 'call', name: 'skill', operation: 'load', args: { name } });
  x.goOn = async (w, stepId) => {
    const all = await got.executor?.resume(w.ctx);
    const mine = all?.find((r) => r.result.stepId === stepId);
    if (mine === undefined) throw new Error('the call did not go on');
    return mine.result;
  };
  x.answer = async (w, decision = 'once') => {
    const last = b.read((r) =>
      r.prepare('SELECT id, step_id FROM actions WHERE run_id = ? ORDER BY id DESC').get([w.ctx.run.id]),
    );
    if (last === undefined) throw new Error('nothing was asked');
    b.decide(String(last['id']), decision);
    return x.goOn(w, String(last['step_id']));
  };
  return x;
}

export function putFiles(folder: string, files: Files): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  }
}
export function tempFolder(t: TestContext): string {
  const folder = mkdtempSync(join(tmpdir(), 'xinu-skills-'));
  t.after(() => {
    chmodSync(folder, 0o700);
    rmSync(folder, { recursive: true, force: true });
  });
  return folder;
}
/** One folder with a skill, read as those of an extension are. */
export const onDisk = (path: string, source = 'other'): DiskSkills =>
  new DiskSkills('external', () => [{ path, source }]);
