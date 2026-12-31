import { readBot, withRights } from '../../bots/bot-file.ts';
import { bodyOf } from '../../bots/front-matter.ts';
import { linesOf, mergedKeeping } from '../../bots/git/lines.ts';
import type { HomeFile, HomeRepo, HomeView } from '../../bots/home-repo.ts';
import { ASKED_BY, BROUGHT_BY } from '../../bots/import/brought.ts';
import type { PlaceItem } from '../../ports.ts';
import { taskIn } from '../../tasks/purge.ts';
import type { Reader } from '../types.ts';
import { linesIn, runsOfTasks, valueOf } from './accounts.ts';
import { BOT } from './bot-doc.ts';
import type { Copied } from './copies.ts';
import { homeRef, lineRef, pathRef } from './files.ts';
import { fileNamed, lineIn } from './names.ts';
import type { Digest } from './rows.ts';
import { preview } from './texts.ts';
import { BotUnit, type Step } from './undo.ts';

/*
 * An import is taken back (L15, rule 39). For the files of `home/` one rule holds: what the import wrote goes, and what
 * anybody else has written there, before it or after it, stays. So nothing here goes by the name of a file. The changes of
 * a place are gone through in their order, and of each version it is known what it says without those of the import.
 */

/** What of the import has to be known once its proposals are empty. A tombstone holds it, so there is no word in it. */
export interface FromImport {
  /** The ids of the changes that it made with the owner's yes. A history that was written anew keeps them. */
  changes: readonly string[];
  /** Of what the owner took in words of their own: digests of the lines that the import had for it. */
  given: readonly string[];
}
type Home = Pick<HomeRepo, 'sides' | 'view'>;

interface Changed {
  id: string;
  commit: string;
  paths: string[];
  reverts: boolean;
  /** The owner's yes to something that an import had asked for, this one or another. */
  isImport: boolean;
  /** They took it in words of their own. */
  isEdited: boolean;
}
interface Unit {
  at: string;
  /** What a version says now. Null: it goes. */
  says(path: string, text: string): string | null | undefined;
  /** The same of what is in force. A text can go here and stay where somebody else had written it. */
  now(path: string, text: string): string | null | undefined;
}

const WHOLE = /^(?:bots\/[^/]+\/)?(?:skills|automations)\/[^/]+(?=\/.)/u;
/** A task or a routine is one thing, by its folder. Anything else is a file. */
const placeOf = (path: string): string => WHOLE.exec(path)?.[0] ?? path;
const isSpaceNote = (path: string): boolean => /^spaces\/[^/]+\/notes\//u.test(path);
/** A bot without one begins as any other, so it stays and is empty. */
const isSoul = (path: string): boolean => /^bots\/[^/]+\/SOUL\.md$/u.test(path);

/** What these imports did in `home/`. Without what another import that stays has said as well. */
export function fromImports(r: Reader, imports: readonly string[], digest: Digest): FromImport {
  if (imports.length === 0) return { changes: [], given: [] };
  const rows = r
    .prepare(
      `SELECT c.change_id, c.origin, q.change FROM home_changes c JOIN proposals q ON q.id = c.proposal_id
       WHERE c.proposal_id IN (${ASKED_BY}) ORDER BY c.n`,
    )
    .all([JSON.stringify(imports)]);
  const given = rows.flatMap((x) => {
    if (x['origin'] !== 'owner' || typeof x['change'] !== 'string') return [];
    const { files = [] } = JSON.parse(x['change']) as { files?: { text: string | null }[] };
    return files.flatMap((f) => linesOf(f.text ?? '').map(digest));
  });
  return { changes: rows.map((x) => String(x['change_id'])), given: [...new Set(given)] };
}

/** The places that these changes touched, with all that anybody did there, in order. */
function changesAt(r: Reader, theirs: ReadonlySet<string>): Map<string, Changed[]> {
  const rows = r
    .prepare(
      `SELECT c.change_id, c.commit_id, c.reverts, c.origin, p.path, EXISTS (SELECT 1 FROM proposals p
         WHERE p.id = c.proposal_id AND ${BROUGHT_BY} IS NOT NULL) AS imported
       FROM home_changes c JOIN home_paths p ON p.n = c.n ORDER BY c.n`,
    )
    .all();
  const places = new Set(
    rows.flatMap((x) => (theirs.has(String(x['change_id'])) ? [placeOf(String(x['path']))] : [])),
  );
  const found = new Map<string, Map<string, Changed>>();
  for (const x of rows) {
    const [id, path] = [String(x['change_id']), String(x['path'])];
    const at = placeOf(path);
    if (!places.has(at)) continue;
    const all = found.get(at) ?? new Map<string, Changed>();
    found.set(at, all);
    const c = all.get(id) ?? {
      ...{ id, commit: String(x['commit_id']), paths: [], reverts: x['reverts'] !== null },
      ...{ isImport: x['imported'] === 1, isEdited: theirs.has(id) && x['origin'] === 'owner' },
    };
    c.paths.push(path);
    all.set(id, c);
  }
  return new Map([...found].map(([at, all]) => [at, [...all.values()]]));
}

function unitsOf(
  r: Reader,
  home: Pick<HomeRepo, 'sides'>,
  o: FromImport,
  digest: Digest,
): { units: Unit[]; unitOf: (path: string) => Unit | undefined } {
  const theirs = new Set(o.changes);
  const given = new Set(o.given);
  const units =
    theirs.size === 0
      ? []
      : [...changesAt(r, theirs)].map(([at, all]): Unit => {
          const unit = BOT.test(at)
            ? new BotUnit(at, at.split('/')[1] ?? '')
            : WHOLE.test(`${at}/x`)
              ? new FolderUnit(at)
              : new TextUnit(at);
          for (const c of all) {
            const { before, after } = home.sides(r, c.commit);
            const stepOf = (path: string): Step => ({
              ...{ was: before?.read(path) ?? null, is: after.read(path), theirs: theirs.has(c.id) },
              ...{ signed: false, reverts: c.reverts },
            });
            // In a history that was written anew a change can be there that changes nothing any more.
            const paths = c.paths.filter((path) => {
              const { was, is } = stepOf(path);
              return was !== is;
            });
            if (paths.length === 0) continue;
            const ofImport = (text: string): string =>
              c.isEdited
                ? linesOf(text)
                    .filter((line) => given.has(digest(line)))
                    .join('')
                : text;
            if (unit instanceof BotUnit) unit.step(stepOf);
            else if (unit instanceof FolderUnit) unit.step(paths, stepOf, ofImport);
            else unit.step(stepOf(at), { isImport: c.isImport, ofImport });
          }
          if (!(unit instanceof BotUnit)) return unit;
          unit.end();
          return new MadeBot(unit);
        });
  const byPlace = new Map(units.map((u) => [u.at, u]));
  return { units, unitOf: (path) => byPlace.get(placeOf(path)) };
}

/** `BOT.yaml` has fields, and is gone through as with an account (`undo.ts`). */
class MadeBot implements Unit {
  readonly at: string;
  readonly bot: BotUnit;

  constructor(bot: BotUnit) {
    [this.at, this.bot] = [bot.at, bot];
  }
  says(path: string, text: string): string | undefined {
    return this.bot.says(path, text);
  }
  now(path: string, text: string): string | undefined {
    return this.bot.says(path, text);
  }
}

/** A note, or any other file of lines. */
class TextUnit implements Unit {
  readonly at: string;
  readonly #said = new Map<string, string | null>();
  #last: string | null = null;
  /** What it says without the import. Null: nothing of it is anybody else's. */
  #clean: string | null = null;

  constructor(at: string) {
    this.at = at;
  }
  step(
    { was, is, theirs, reverts }: Step,
    { isImport, ofImport }: { isImport: boolean; ofImport: (text: string) => string },
  ): void {
    this.#last = is;
    if (is === null) {
      this.#clean = null;
      return;
    }
    const known = reverts ? this.#said.get(is) : undefined;
    if (known !== undefined) this.#clean = known;
    // Taken in words of their own, it is two things: what the import had for it, and then what the owner made of that.
    else if (theirs) this.#clean = withoutThose(this.#clean, ofImport(is), is);
    // A new export brings the whole of its file, and what an earlier one had there ends with that.
    else if (was === null || (isImport && isSpaceNote(this.at))) this.#clean = is;
    else this.#clean = withoutThose(this.#clean, was, is);
    // Whoever else has written the same text as well keeps it.
    if (this.#said.get(is) !== is) this.#said.set(is, this.#clean);
  }
  says(_: string, text: string): string | null {
    const known = this.#said.get(text);
    return this.#there(known === undefined ? this.#byHand(text) : known);
  }
  now(_: string, text: string): string | null {
    return this.#there(text === this.#last ? this.#clean : this.#byHand(text));
  }
  /** A version that none of our changes has made was written by hand, on what stood there. */
  #byHand(text: string): string | null {
    return this.#last === null ? text : withoutThose(this.#clean, this.#last, text);
  }
  #there(text: string | null): string | null {
    return text ?? (isSoul(this.at) ? '' : null);
  }
}

const frontIn = (text: string): string => text.slice(0, text.length - bodyOf(text).length);
/** Of the first lines of a note only its space stays with what somebody else wrote below them: it says who may read it. */
const spaceIn = (front: string): string => {
  const line = linesOf(front).find((x) => x.startsWith('space:'));
  return line === undefined ? '' : `---\n${line.trimEnd()}\n---\n`;
};
/** What was changed between the two, on the text without what goes. */
function withoutThose(clean: string | null, was: string, is: string): string | null {
  if (was === clean || is === clean) return is;
  if (was === is) return clean;
  const [old, now] = [frontIn(was), frontIn(is)];
  const front = mergedKeeping(old, clean === null ? spaceIn(old) : frontIn(clean), now);
  const body = mergedKeeping(bodyOf(was), clean === null ? '' : bodyOf(clean), bodyOf(is));
  if (clean === null && body.trim() === '') return null;
  const own = frontIn(front) === front && front !== '---\n---\n' ? front : '';
  return `${own}${clean === null ? body.replace(/^(?:[^\S\n]*\n)+/u, '') : body}`;
}

/**
 * A task or a routine. It goes whole from when the import made it until it was taken away, whoever has changed or switched
 * it meanwhile. One that somebody makes under the same name after that, or had there before, is theirs.
 */
class FolderUnit implements Unit {
  readonly at: string;
  readonly #there = new Set<string>();
  readonly #goes = new Set<string>();
  readonly #stays = new Set<string>();
  /** The lines that the import had for each of its files. */
  readonly #given = new Map<string, Set<string>>();
  #isTheirs = false;

  constructor(at: string) {
    this.at = at;
  }
  get isTheirs(): boolean {
    return this.#isTheirs;
  }
  step(paths: readonly string[], stepOf: (path: string) => Step, ofImport: (text: string) => string): void {
    const steps = paths.map((path) => ({ path, ...stepOf(path) }));
    const isNew = this.#there.size === 0 && steps.every((s) => s.was === null);
    if (isNew)
      this.#isTheirs = steps.some(
        (s) => s.theirs || (s.reverts && s.is !== null && this.#goes.has(textAt(s.path, s.is))),
      );
    for (const { path, was, is, theirs } of steps) {
      if (is === null) {
        this.#there.delete(path);
        continue;
      }
      this.#there.add(path);
      const isOurs = this.#isTheirs || (theirs && was === null);
      (isOurs ? this.#goes : this.#stays).add(textAt(path, is));
      if (!theirs) continue;
      const lines = this.#given.get(path) ?? new Set();
      for (const line of saidIn(path, ofImport(is))) lines.add(line);
      this.#given.set(path, lines);
    }
    if (this.#there.size === 0) this.#isTheirs = false;
  }
  says(path: string, text: string): string | null {
    const at = textAt(path, text);
    if (this.#stays.has(at)) return text;
    return this.#goes.has(at) || this.#isTheirs ? null : text;
  }
  now(path: string, text: string): string | null {
    return this.#isTheirs ? null : this.says(path, text);
  }
  /** What stands there now and did not come with the import. */
  since(path: string, text: string): string[] {
    const given = this.#given.get(path);
    return this.#isTheirs ? saidIn(path, text).filter((line) => given?.has(line) !== true) : [];
  }
}
const textAt = (path: string, text: string): string => `${path}\n${text}`;
const isRoutine = (at: string): boolean => at.includes('/automations/');
const nameIn = (at: string): string => at.slice(at.lastIndexOf('/') + 1);
/** The words of a file of a task or a routine, line by line. `task.json` says nothing that `SKILL.md` does not. */
function saidIn(path: string, text: string): string[] {
  if (path.endsWith('/task.json')) return [];
  if (!path.endsWith('/automation.json')) return linesIn(path, text).filter((x) => /[\p{L}\p{N}]/u.test(x));
  return text.split('\n').flatMap((line) => {
    const said = /^ {2}"(?:name|prompt)": (".*"),?$/u.exec(line)?.[1];
    return said === undefined ? [] : [String(JSON.parse(said))];
  });
}

// -- What a purge does with it

/** What a version of a file says without the import. Undefined: it has nothing to do with this file. */
export function saysWithout(
  r: Reader,
  home: Home,
  o: FromImport,
  digest: Digest,
): (path: string, text: string) => string | null | undefined {
  const { unitOf } = unitsOf(r, home, o, digest);
  return (path, text) => unitOf(path)?.says(path, text);
}

/** The lines of a file that the owner wrote, or an import brought: no bot has made them of something else. As refs. */
export function linesOfOthers(r: Reader, home: Home, path: string, digest: Digest): Set<string> {
  const rows = r
    .prepare(
      `SELECT c.commit_id FROM home_changes c JOIN home_paths p ON p.n = c.n
       WHERE p.path = ? AND c.origin IN ('owner', 'imported')`,
    )
    .all([path]);
  return new Set(
    rows.flatMap((x) => {
      const { before, after } = home.sides(r, String(x['commit_id']));
      const had = new Set((before?.read(path) ?? '').split('\n'));
      const now = (after.read(path) ?? '').split('\n');
      return now.filter((line) => !had.has(line)).map((line) => lineRef(digest, path, line));
    }),
  );
}

const livesAt = (view: HomeView, at: string): { path: string; text: string }[] =>
  (view.read(at) === null ? view.list(at) : [at]).flatMap((path) => {
    const text = view.read(path);
    return text === null || placeOf(path) !== at ? [] : [{ path, text }];
  });

/**
 * What has to change in force before the history is written anew: fields of a bot, and what stands there now while an older
 * version of the same bytes stays. A bot that the import had made is put away: without its words nobody would know what it
 * is for. The first bot stays, as there has to be one.
 */
export function filesWithout(r: Reader, home: Home, o: FromImport, digest: Digest): HomeFile[] {
  const view = home.view(r);
  if (view === null) return [];
  return unitsOf(r, home, o, digest).units.flatMap((u) =>
    livesAt(view, u.at).flatMap(({ path, text }): HomeFile[] => {
      const now = u.now(path, text);
      if (u instanceof MadeBot) {
        const left = isPutAway(u, now ?? text) ? putAway(now ?? text) : (now ?? text);
        return left === text ? [] : [{ path, text: left }];
      }
      return now === undefined || now === text || u.says(path, text) === now ? [] : [{ path, text: now }];
    }),
  );
}
const isPutAway = (u: MadeBot, text: string): boolean => {
  const { says, file } = readBot(text);
  return u.bot.isMade && !says.primary && file.archived !== true;
};
const putAway = (text: string): string => withRights(text, { rights: readBot(text).says, archived: true });

export interface TakenBack {
  from: FromImport;
  /** For the sheet: what goes, and what of the owner's own goes or stops with it. */
  items: PlaceItem[];
  /** Runs of tasks that go. */
  taskRuns: string[];
  /** What is looked for in the copies. */
  copied: Copied;
}
/** So many lines that were added to one task are told by themselves. */
const MOST_LINES = 20;

/** What goes out of `home/` with these imports. */
export async function takenBack(
  read: <T>(fn: (r: Reader) => T) => T,
  home: Home & Pick<HomeRepo, 'versions'>,
  imports: readonly string[],
  digest: Digest,
): Promise<TakenBack> {
  const from = read((r) => fromImports(r, imports, digest));
  const nothing = { from, items: [], taskRuns: [], copied: { texts: [], skills: [] } };
  if (from.changes.length === 0) return nothing;
  const { units, unitOf } = read((r) => unitsOf(r, home, from, digest));
  const goes = new Map<string, { at: string; path: string; words: string; isWhole: boolean }>();
  const [gone, kept] = [new Set<string>(), new Set<string>()];
  const [goneTasks, keptTasks] = [new Set<string>(), new Set<string>()];
  for await (const { path, text } of home.versions()) {
    const unit = unitOf(path);
    const says = unit?.says(path, text);
    if (unit === undefined || says === undefined) continue;
    const left = new Set(linesIn(path, says).map(valueOf));
    for (const line of left) kept.add(line);
    const task = taskIn(path, text);
    if (task !== null) (says === null ? goneTasks : keptTasks).add(task.id);
    const known = goes.get(unit.at);
    if (says === text) {
      if (known !== undefined) known.isWhole = false;
      else goes.set(unit.at, { at: unit.at, path, words: '', isWhole: false });
      continue;
    }
    // A heading, such as "Steps", stands in what others wrote too.
    const lines = linesIn(path, text).filter((line) => !line.startsWith('#') && !left.has(valueOf(line)));
    for (const line of lines) gone.add(valueOf(line));
    goes.set(unit.at, {
      ...{ at: unit.at, path, isWhole: says === null && known?.isWhole !== false },
      words: known === undefined || known.words === '' ? (lines[0] ?? path) : known.words,
    });
  }
  const all = [...goes.values()].filter((x) => x.words !== '');
  const isFolder = (at: string): boolean => unitOf(`${at}/x`) instanceof FolderUnit;
  const items = all.map(({ at, path, words, isWhole }): PlaceItem => {
    const about = { kind: 'file', at: 0 };
    if (isFolder(at)) {
      const what = isRoutine(at) ? 'routine' : 'task';
      const said = preview(`The whole ${what} ${nameIn(at)}`);
      return { ...about, ref: pathRef(digest, at), title: `A ${what}`, preview: said };
    }
    const title = isWhole ? fileNamed(path) : lineIn(path);
    return { ...about, ref: (isWhole ? pathRef : homeRef)(digest, path), title, preview: preview(words) };
  });
  const tasks = [...goneTasks].filter((id) => !keptTasks.has(id));
  return {
    from,
    ...read((r) => ({
      items: [...items, ...ownWords(home.view(r), units, unitOf, digest)],
      taskRuns: runsOfTasks(r, tasks),
    })),
    copied: {
      texts: [...gone].filter((line) => !kept.has(line)),
      skills: all.flatMap(({ at, isWhole }) =>
        !isFolder(at) || isRoutine(at)
          ? []
          : [{ bot: /^bots\/([^/]+)\//u.exec(at)?.[1] ?? null, name: nameIn(at), whole: isWhole }],
      ),
    },
  };
}

/** What of others goes with a task or a routine of the import, and what of theirs stops with a bot that is put away. */
function ownWords(
  view: HomeView | null,
  units: readonly Unit[],
  unitOf: (path: string) => Unit | undefined,
  digest: Digest,
): PlaceItem[] {
  if (view === null) return [];
  return units.flatMap((u): PlaceItem[] => {
    if (u instanceof FolderUnit) {
      const title = `Written since in the ${isRoutine(u.at) ? 'routine' : 'task'} ${nameIn(u.at)}`;
      const all = livesAt(view, u.at).flatMap(({ path, text }) =>
        u.since(path, text).map((line) => ({ ref: lineRef(digest, path, line), preview: preview(line) })),
      );
      const rest = all.length - MOST_LINES;
      const more = { ref: `${pathRef(digest, u.at)}:more`, preview: `And ${rest} more lines` };
      return [...all.slice(0, MOST_LINES), ...(rest > 0 ? [more] : [])].map((x) => ({
        ...{ kind: 'file', at: 0, title },
        ...x,
      }));
    }
    const text = u instanceof MadeBot ? view.read(u.at) : null;
    if (text === null || !(u instanceof MadeBot) || !isPutAway(u, text)) return [];
    const bot = u.at.slice(0, u.at.lastIndexOf('/'));
    const own = [...view.list(`${bot}/automations`), ...view.list(`${bot}/skills`)].filter((path) => {
      const is = /\/(?:automation\.json|SKILL\.md)$/u.test(path) ? view.read(path) : null;
      const unit = unitOf(path);
      return is !== null && (unit === undefined || unit.now(path, is) !== null);
    });
    return own.map((path) => {
      const at = placeOf(path);
      return {
        ...{ ref: pathRef(digest, at), kind: 'file', at: 0 },
        ...(isRoutine(at)
          ? { title: 'A routine of yours', preview: `${nameIn(at)} stops, as its bot is put away` }
          : { title: 'A task of yours', preview: `${nameIn(at)} is out of use, as its bot is put away` }),
      };
    });
  });
}
