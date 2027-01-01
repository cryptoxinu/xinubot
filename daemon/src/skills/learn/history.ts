import type { JsonObject, LearntRow } from '@xinu/proto';
import { type LoggedChange, changesOf } from '../../bots/home-log.ts';
import type { HomeRepo, HomeView } from '../../bots/home-repo.ts';
import { shownIn, spacesOfSkillText } from '../../bots/skill-front.ts';
import type { Reader } from '../../engine/rows.ts';
import { isLearned } from '../../tasks/learned/types.ts';
import { taskAt } from '../../tasks/teach/files.ts';
import { SKILL_FILE, plainLine } from '../folder.ts';
import { lineFromName } from '../listed.ts';

const MOST = 60;
/** More than one change can stand behind one line, and some behind none. */
const MOST_READ = 240;
const MOST_OF_FROM = 200;

/** A skill of the bot or one that all share, as a path of `home/` names it. */
interface Place {
  folder: string;
  name: string;
  isShared: boolean;
}
function placesIn(paths: readonly string[], bot: string): Place[] {
  const all = new Map<string, Place>();
  // The steps of a site are a line of their task and not a skill of their own.
  for (const path of paths.filter((p) => !isLearned(p)))
    for (const [root, isShared] of [
      [`bots/${bot}/skills/`, false],
      ['skills/', true],
    ] as const) {
      const [name = '', ...rest] = path.startsWith(root) ? path.slice(root.length).split('/') : [];
      if (rest.length > 0) all.set(`${root}${name}`, { folder: `${root}${name}`, name, isShared });
    }
  return [...all.values()];
}

/** The skill as it stood then, or null where it was not there or belongs to a space that the bot does not work in. */
function stoodAt(
  view: HomeView | null,
  bot: string,
  p: Place,
  spaces: readonly string[],
): { title: string; task?: string } | null {
  const text = view?.read(`${p.folder}/${SKILL_FILE}`) ?? null;
  if (text === null) return null;
  const seen = shownIn(spacesOfSkillText(text), spaces);
  if (seen === null || !seen.some((s) => spaces.includes(s))) return null;
  const task = p.isShared ? null : taskAt(view, bot, p.name);
  return task === null ? { title: lineFromName(p.name) } : { title: task.title, task: task.id };
}

/** What the card of its proposal said of where it is from. */
function proposalOf(r: Reader, id: string | undefined): { from?: string; isTainted: boolean } | null {
  if (id === undefined) return null;
  const row = r.prepare("SELECT source, tainted FROM proposals WHERE id = ? AND kind = 'skill'").get([id]);
  if (row === undefined) return null;
  const { learntFrom } = JSON.parse(String(row['source'])) as JsonObject;
  const from = typeof learntFrom === 'string' ? plainLine(learntFrom, MOST_OF_FROM) : '';
  return { isTainted: Number(row['tainted']) === 1, ...(from === '' ? {} : { from }) };
}
/** Who had the idea. What the owner accepted on a card is the bot's own, though they have signed it. */
function wayOf(c: LoggedChange, p: ReturnType<typeof proposalOf>): LearntRow['way'] {
  if (p === null) return c.actor.startsWith('owner') ? 'told' : 'noticed';
  return p.from !== undefined || p.isTainted ? 'read' : 'noticed';
}

/**
 * What a bot learned over time, the newest first: each skill that came, changed or went, whose idea it was and where it is
 * from. All of it is read from the history of `home/`, so what was purged or taken back out of it is not told either.
 */
export function learntOf(
  r: Reader,
  home: Pick<HomeRepo, 'sides'>,
  bot: string,
  spaces: readonly string[],
  most = MOST,
): LearntRow[] {
  const changes = [`bots/${bot}/skills`, 'skills'].flatMap((folder) => changesOf(r, folder, MOST_READ));
  const once = new Map(changes.map((c) => [c.changeId, c]));
  const rows: LearntRow[] = [];
  // A change that is made again after a purge has the same id and another commit; only the one in force can be read.
  for (const c of [...once.values()].sort((a, b) => b.at - a.at)) {
    if (rows.length >= most) break;
    if (c.verb === 'forget') continue;
    const { before, after } = home.sides(r, c.changeId);
    for (const place of placesIn(c.paths, bot)) {
      const [was, is] = [before, after].map((view) => stoodAt(view, bot, place, spaces));
      const now = is ?? was;
      if (now == null) continue;
      const p = proposalOf(r, c.proposalId);
      rows.push({
        ...{ at: c.at, title: now.title, way: wayOf(c, p) },
        what: is == null ? 'gone' : was != null ? 'changed' : c.verb === 'revert' ? 'back' : 'new',
        ...(p?.from === undefined ? {} : { from: p.from }),
        ...(place.isShared ? { shared: true } : {}),
        ...(is?.task === undefined ? {} : { task: is.task }),
      });
    }
  }
  return rows.slice(0, most);
}
