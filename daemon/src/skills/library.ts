import type { HomeRepo } from '../bots/home-repo.ts';
import type { Workspace } from '../engine/workspace.ts';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import { headOf } from '../tools/cut.ts';
import { sha256 } from '../tools/files/hash.ts';
import { copySkill, rootOf } from './copy.ts';
import type { DiskSkills } from './disk-source.ts';
import { type Finding, findSkills, isMisspelt, plain } from './find.ts';
import { SKILL_FILE, digestOf, readSkill, requireSize, scriptsIn } from './folder.ts';
import { HomeSkills, isBroken } from './home-source.ts';
import { entryOf, indexText } from './index-text.ts';
import { type OffReason, type SkillSettings, lineOf, mayCopy, settingsOf, whyOff } from './settings.ts';
import type { ListedSkill, SkillFiles, SkillOrigin, SkillRef, SkillSource } from './types.ts';
import { noteUse, usesOf } from './uses.ts';

/** A longer body is cut at the end of a line; the whole of it is in the copy (rule 8). */
export const MAX_BODY = 12_000;
/** Of the skills of one bot's own, those that are on (rule 19). */
export const MAX_OWN = 40;

export interface Loaded {
  body: string;
  /** The folder of the copies, from the `files/` of the run. */
  root: string;
  files: string[];
  blockedScripts: string[];
  truncated: boolean;
}
export interface SkillState {
  qualifiedName: string;
  line: string;
  enabled: boolean;
  digest: string;
  reason?: string;
  uses30d: number;
  lastUsedAt?: number;
}
export interface SkillLibrary {
  /** What this bot can load in this space, one of each name, in the order of precedence. */
  listFor(bot: string, space: string): Promise<SkillRef[]>;
  /** By its name or its whole name. `not_found` names those that are spelt nearly so. */
  resolve(bot: string, space: string, name: string): Promise<SkillRef>;
  /** Reads the bytes once, holds them against the pinned digest, and copies these bytes for the run. */
  materialise(ref: SkillRef, runId: string): Promise<Loaded>;
  /** What the words of the owner ask for; nothing when it is not clear. */
  find(bot: string, space: string, said: string): Promise<Finding[]>;
  /** Every skill there is for this bot, also those that are off and folders that are none. */
  states(bot: string, space: string): Promise<SkillState[]>;
  /** In `wire`: one more place where skills come from. */
  addSource(s: SkillSource): void;
}
declare module '../host.ts' {
  interface PortMap {
    skills: SkillLibrary;
  }
}

const ORDER: readonly SkillOrigin[] = ['bot', 'shared', 'external', 'plugin', 'builtin'];
const WHY: Readonly<Record<OffReason, string>> = {
  not_for_this_bot: 'the owner has it on for other bots only',
  switched_off: 'the owner has switched it off',
  changed: 'it is not what the owner allowed; it was changed since',
  not_enabled: 'the owner has not switched it on yet',
  not_in_this_space: 'it is for another space',
};

export interface LibraryParts {
  store: () => Store;
  clock: Clock;
  home: () => HomeRepo;
  workspaces: () => Workspace;
  builtin: DiskSkills;
  external: DiskSkills;
  /** Tells the owner, once for each skill and digest. */
  tell: (t: Tx, ref: SkillRef, runId: string) => void;
}
interface Seen {
  skill: ListedSkill;
  off: OffReason | null;
}

export class Library implements SkillLibrary {
  readonly #o: LibraryParts;
  readonly own: HomeSkills;
  readonly shared: HomeSkills;
  readonly #sources: SkillSource[];
  /** The digests of the skills that ship, as they were when this process began. */
  readonly #pinned = new Map<string, string>();
  readonly #told = new Set<string>();
  /** To which bot a listed skill belongs, for reading it. */
  readonly #botOf = new WeakMap<SkillRef, string>();

  constructor(o: LibraryParts) {
    this.#o = o;
    this.own = new HomeSkills('bot', o);
    this.shared = new HomeSkills('shared', o);
    this.#sources = [this.own, this.shared, o.external, o.builtin];
  }

  addSource(s: SkillSource): void {
    if (this.#sources.some((x) => x.origin === s.origin))
      throw new XinuError('conflict', `there is already a source of ${s.origin} skills`);
    this.#sources.push(s);
  }

  /** At the start: what ships is what it is now. */
  async pin(): Promise<void> {
    for (const { qualifiedName, digest } of await this.#o.builtin.list())
      this.#pinned.set(qualifiedName, digest);
  }

  settings(): SkillSettings {
    return this.#o.store().readTx(settingsOf);
  }

  /** All that can be read, in the order of precedence, with the reason of each that is off. */
  async #all(bot: string, space: string, settings: SkillSettings): Promise<Seen[]> {
    const lists = await Promise.all(this.#sources.map((s) => s.list(bot)));
    return lists
      .flat()
      .map((skill, i) => ({ skill, i }))
      .sort((a, b) => ORDER.indexOf(a.skill.origin) - ORDER.indexOf(b.skill.origin) || a.i - b.i)
      .map(({ skill }) => {
        this.#botOf.set(skill, bot);
        return { skill, off: this.#why(skill, { bot, space, settings }) };
      });
  }
  #why(s: ListedSkill, o: { bot: string; space: string; settings: SkillSettings }): OffReason | null {
    if (s.origin === 'builtin' && this.#pinned.get(s.qualifiedName) !== s.digest) return 'changed';
    const off = whyOff(s, o.bot, o.settings);
    if (off !== null) return off;
    return s.spaces.length > 0 && !s.spaces.includes(o.space) ? 'not_in_this_space' : null;
  }

  /** One of each name: the first that is on. One that is off hides none behind it. */
  async #on(bot: string, space: string): Promise<{ skills: ListedSkill[]; settings: SkillSettings }> {
    const settings = this.settings();
    const names = new Set<string>();
    const skills = (await this.#all(bot, space, settings)).flatMap(({ skill, off }) => {
      if (off !== null || names.has(skill.name)) return [];
      names.add(skill.name);
      return [skill];
    });
    return { skills, settings };
  }

  async listFor(bot: string, space: string): Promise<ListedSkill[]> {
    return (await this.#on(bot, space)).skills;
  }

  /** The part of the prompt. A skill that only the owner calls is not in it. */
  async index(bot: string, space: string): Promise<string> {
    const { skills, settings } = await this.#on(bot, space);
    const uses = this.#o.store().readTx((r) => usesOf(r, this.#o.clock.now()));
    return indexText(
      skills
        .filter((s) => s.onlyByName !== true)
        .map((s) => entryOf(s, lineOf(s, settings), uses.get(s.key)?.count ?? 0)),
    );
  }

  async find(bot: string, space: string, said: string): Promise<Finding[]> {
    if (said.trim() === '') return [];
    const { skills, settings } = await this.#on(bot, space);
    const free = skills.filter((s) => s.onlyByName !== true || isCalled(said, s.name));
    return findSkills(
      said,
      // The owner's own line for a skill of somebody else is as good as a description.
      free.map((s) =>
        s.trusted ? s : { name: s.name, about: { ...s.about, description: lineOf(s, settings) } },
      ),
    );
  }

  async resolve(bot: string, space: string, name: string): Promise<ListedSkill> {
    const wanted = plain(name.trim().replace(/^\//, ''));
    const all = await this.#all(bot, space, this.settings());
    const hits = all.filter(({ skill }) => skill.qualifiedName === wanted || skill.name === wanted);
    const on = hits.find((h) => h.off === null);
    if (on !== undefined) return on.skill;
    const [first] = hits;
    if (first === undefined)
      throw new XinuError('not_found', `there is no skill ${shown(name)}${near(wanted, all)}`);
    if (first.off === 'changed') throw this.#changed(first.skill);
    throw new XinuError(
      first.off === 'not_in_this_space' ? 'policy_blocked' : 'not_found',
      `the skill ${first.skill.qualifiedName} is off: ${WHY[first.off ?? 'not_enabled']}`,
    );
  }

  /** The refusal of a skill whose bytes are not the pinned ones. The caller tells the owner with `raise`. */
  #changed(skill: ListedSkill): SkillChanged {
    return new SkillChanged(skill, `the skill ${skill.qualifiedName} was not loaded: ${WHY.changed}`);
  }
  raise(e: SkillChanged, runId: string): void {
    const { key, digest } = e.skill;
    if (this.#told.has(`${key} ${digest}`)) return;
    this.#told.add(`${key} ${digest}`);
    this.#o.store().tx((t) => this.#o.tell(t, e.skill, runId));
  }

  async materialise(ref: SkillRef, runId: string): Promise<Loaded> {
    const skill = ref as ListedSkill;
    const source = this.#sources.find((s) => s.origin === skill.origin);
    const bot = this.#botOf.get(ref);
    if (source === undefined || bot === undefined)
      throw new XinuError('not_found', `the skill ${ref.qualifiedName} is not from this library`);
    const files = await source.read(skill, bot);
    requireSize(
      files.size,
      [...files.values()].reduce((n, d) => n + d.byteLength, 0),
    );
    if (digestOf(files) !== skill.digest) {
      if (skill.origin === 'bot' || skill.origin === 'shared')
        throw new XinuError('conflict', `the skill ${ref.qualifiedName} was changed just now; load it again`);
      this.#o.builtin.forget(skill);
      this.#o.external.forget(skill);
      throw this.#changed(skill);
    }
    return this.#take(skill, files, runId);
  }

  async #take(skill: ListedSkill, files: SkillFiles, runId: string): Promise<Loaded> {
    const settings = this.settings();
    const blocked = scriptsIn(files).filter(
      (path) => !mayCopy(skill, settings, path, sha256(files.get(path) ?? new Uint8Array())),
    );
    const copied = new Map([...files].filter(([path]) => !blocked.includes(path)));
    const root = rootOf(skill.qualifiedName);
    await copySkill(this.#o.workspaces(), runId, {
      ...{ root, files: copied, labels: skill.labels },
      origin: skill.trusted ? (skill.origin === 'builtin' ? 'system' : 'owner') : 'untrusted',
    });
    this.#o.store().tx((t) => noteUse(t, skill.key, this.#o.clock.now()));
    const { body } = readSkill(new TextDecoder().decode(files.get(SKILL_FILE)));
    return {
      ...{ body: cutBody(body), root, blockedScripts: blocked, truncated: body.length > MAX_BODY },
      files: [...copied.keys()].sort(),
    };
  }

  async states(bot: string, space: string): Promise<SkillState[]> {
    const settings = this.settings();
    const uses = this.#o.store().readTx((r) => usesOf(r, this.#o.clock.now()));
    const names = new Set<string>();
    const good = (await this.#all(bot, space, settings)).map(({ skill, off }): SkillState => {
      const hidden = off === null && names.has(skill.name);
      if (off === null) names.add(skill.name);
      const used = uses.get(skill.key);
      const reason =
        off !== null
          ? WHY[off]
          : hidden
            ? 'another one of this name comes first; it is loaded by its whole name'
            : null;
      return {
        ...{ qualifiedName: skill.qualifiedName, line: lineOf(skill, settings), enabled: off === null },
        ...{ digest: skill.digest, uses30d: used?.count ?? 0 },
        ...(reason === null ? {} : { reason }),
        ...(used === undefined ? {} : { lastUsedAt: used.lastAt }),
      };
    });
    const broken = await Promise.all(this.#sources.map(async (s) => (await s.broken?.(bot)) ?? []));
    return [
      ...good,
      ...broken.flat().map(({ qualifiedName, problem }) => ({
        ...{ qualifiedName, line: '', enabled: false, digest: '', reason: problem, uses30d: 0 },
      })),
    ];
  }

  /** How many skills of its own a bot has on, in one state of `home/`. */
  ownOn(t: Tx, bot: string, at: 'before' | 'after', commit: string): number {
    const view = this.#o.home().sides(t, commit)[at];
    const settings = settingsOf(t);
    return this.own.in(t, bot, view).filter((s) => !isBroken(s) && whyOff(s, bot, settings) === null).length;
  }
}

/** Thrown by `resolve` and `materialise` for a skill that somebody changed. */
export class SkillChanged extends XinuError {
  readonly skill: ListedSkill;
  constructor(skill: ListedSkill, message: string) {
    super('conflict', message);
    this.skill = skill;
  }
}

export const isCalled = (said: string, name: string): boolean =>
  new RegExp(`(?:^|\\s)/${name}(?![\\w-])`).test(plain(said));

/** A name as the model gave it, without what could be a text of its own. */
const shown = (name: string): string => `"${name.replace(/[^\w:/ -]/g, '').slice(0, 80)}"`;
function near(wanted: string, all: readonly Seen[]): string {
  const names = [...new Set(all.flatMap(({ skill, off }) => (off === null ? [skill.name] : [])))];
  const parts = wanted.replace(/^.*:/, '').split('-');
  const close = names.filter(
    (n) => isMisspelt(n, wanted) || n.split('-').some((p) => p.length > 3 && parts.includes(p)),
  );
  const list = (close.length > 0 ? close : names).slice(0, 10);
  if (list.length === 0) return '';
  return close.length > 0 ? `. Perhaps ${list.join(', ')}` : `. There are ${list.join(', ')}`;
}

function cutBody(body: string): string {
  if (body.length <= MAX_BODY) return body;
  const head = headOf(body, MAX_BODY);
  const end = head.lastIndexOf('\n');
  return end > 0 ? head.slice(0, end) : head;
}
