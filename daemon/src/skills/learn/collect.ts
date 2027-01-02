import { changesOf } from '../../bots/home-log.ts';
import type { HomeView } from '../../bots/home-repo.ts';
import { shownIn, spacesOfSkillText } from '../../bots/skill-front.ts';
import type { Reader } from '../../engine/rows.ts';
import { digests } from '../../memory/tombstones.ts';
import type { Tx } from '../../store/index.ts';
import { settingsOf } from '../settings.ts';
import { usesOf } from '../uses.ts';
import { type Correction, correctionsOf, groupsOf } from './corrections.ts';

export type FindingKind = 'corrected' | 'loaded_corrected' | 'other_way' | 'series' | 'unused';
export interface Finding {
  kind: FindingKind;
  /** A digest of what the cases have in common. */
  key: string;
  /** Ids of messages and runs, the newest last. */
  refs: string[];
  /** Of corrections: for each of `refs` the digests of what it is about, none for a run. It is not kept with the finding. */
  about?: string[][];
  /** So many cases. */
  count: number;
  /** For the run that judges it: ids and names, and no word of what was said. */
  says: string;
}

export const DAY_MS = 86_400_000;
/** What the collector reads. */
export const WINDOW_MS = 28 * DAY_MS;
const HOUR_MS = 3_600_000;
const UNUSED_MS = 60 * DAY_MS;
/** Fewer than these say nothing of a skill that nobody uses (rule 21). */
export const LEAST_RUNS = 10;
export const LEAST_MS = 14 * DAY_MS;
const MOST_RUNS = 2000;
const MOST_REFS = 20;
const SERIES = { least: 3, most: 10, runs: 3 } as const;
/** They say how the bot works and not what it did. */
const ASIDE = new Set(['skill', 'skill_admin', 'send_card', 'tool_search', 'tool_call', 'session_search']);
/** The name of a connected tool is the word of a stranger. One that could be more than a name is left out. */
const NAME = /^[\w:./-]{1,80}$/;
const SKILL_NAME = /^skill:(?:shared|bot\/[^/:]+):([a-z0-9-]{1,64})$/;

interface OneRun {
  id: string;
  steps: { op: string; isDone: boolean }[];
}
export interface Place {
  bot: string;
  space: string;
}

/** Root runs that the owner began, in chats that are not private to one device. */
const OWNERS = `FROM runs r JOIN threads h ON h.id = r.thread_id
  WHERE r.bot = ?1 AND r.space = ?2 AND r.parent_id IS NULL AND r.source = 'owner' AND h.private_to IS NULL`;
export const countRuns = (r: Reader, { bot, space }: Place, since: number): number =>
  Number(r.prepare(`SELECT count(*) AS n ${OWNERS} AND r.created_at >= ?3`).get([bot, space, since])?.['n']);

function runsOf(r: Reader, { bot, space }: Place, since: number): OneRun[] {
  const runs = r
    .prepare(`SELECT r.id ${OWNERS} AND r.created_at >= ?3 ORDER BY r.rowid DESC LIMIT ?4`)
    .all([bot, space, since, MOST_RUNS])
    .reverse();
  const steps = r.prepare(
    "SELECT tool, operation, status FROM steps WHERE run_id = ? AND kind = 'tool' ORDER BY n, id",
  );
  return runs.map(({ id }) => ({
    id: String(id),
    steps: steps.all([id ?? null]).flatMap((s) => {
      const op = [s['tool'], s['operation']].filter((x) => typeof x === 'string' && x !== '').join('.');
      const isKnown = s['status'] === 'done' || s['status'] === 'failed';
      return isKnown && NAME.test(op) && !ASIDE.has(String(s['tool']))
        ? [{ op, isDone: s['status'] === 'done' }]
        : [];
    }),
  }));
}

/** What a correction is about, as digests that say nothing outside this bot and space. */
export const aboutDigests = (
  digest: (s: string) => string,
  { bot, space }: Place,
  { about }: Pick<Correction, 'about'>,
): string[] => [...about].map((w) => digest(`about\n${bot}\n${space}\n${w}`)).sort();

/** Of a group: the word for each, and its ids. */
const ids = (refs: readonly string[]): string => refs.slice(-MOST_REFS).join(', ');

interface Case {
  runId: string;
  c: Correction;
}
/**
 * What was corrected after one skill, each matter by itself, so that a no to one of them leaves the others. Those that
 * have nothing in common say together that the skill does not do.
 */
function mattersOf(all: readonly Case[]): Case[][] {
  const groups = groupsOf(all.map(({ c }) => c)).map((g) => all.filter(({ c }) => g.includes(c)));
  const rest = all.filter((x) => !groups.some((g) => g.includes(x)));
  return [...groups, rest].filter((g) => g.length > 1);
}

function corrected(
  r: Reader,
  at: Place,
  all: readonly Correction[],
  digest: (s: string) => string,
): Finding[] {
  const before = r.prepare(
    `SELECT r.id FROM messages m JOIN runs r ON r.id = m.run_id
     WHERE m.thread_id = ?1 AND m.n < (SELECT n FROM messages WHERE id = ?2)
       AND r.parent_id IS NULL AND r.created_at >= ?3 ORDER BY m.n DESC LIMIT 1`,
  );
  const loaded = r.prepare('SELECT skill FROM skill_loads WHERE run_id = ? ORDER BY skill');
  const bySkill = new Map<string, Case[]>();
  for (const c of all) {
    const runId = before.get([c.threadId, c.messageId, c.at - HOUR_MS])?.['id'];
    if (typeof runId !== 'string') continue;
    for (const { skill } of loaded.all([runId])) {
      const key = String(skill);
      bySkill.set(key, [...(bySkill.get(key) ?? []), { runId, c }]);
    }
  }
  const cases = [...bySkill].flatMap(([key, x]) =>
    SKILL_NAME.test(key) ? mattersOf(x).map((matter) => ({ key, matter })) : [],
  );
  const taken = new Set(cases.flatMap(({ matter }) => matter.map(({ c }) => c.messageId)));
  return [
    ...cases.map(({ key, matter }): Finding => {
      const about = new Map<string, string[]>();
      for (const { runId, c } of matter) about.set(runId, []).set(c.messageId, aboutDigests(digest, at, c));
      const refs = [...about.keys()];
      const name = SKILL_NAME.exec(key)?.[1] ?? '';
      const first = matter[0]?.c.messageId ?? '';
      return {
        ...{ kind: 'loaded_corrected', key: digest(`loaded_corrected\n${key}\n${first}`), refs },
        ...{ about: [...about.values()], count: matter.length },
        says: `The skill ${name} was loaded, and then the owner corrected the work, ${matter.length} times: ${ids(refs)}`,
      };
    }),
    ...groupsOf(all.filter((c) => !taken.has(c.messageId))).map((g): Finding => {
      const refs = g.map((c) => c.messageId);
      return {
        ...{ kind: 'corrected', key: digest(`corrected\n${refs[0] ?? ''}`), refs, count: g.length },
        about: g.map((c) => aboutDigests(digest, at, c)),
        says: `The owner corrected the same thing ${g.length} times: ${ids(refs)}`,
      };
    }),
  ];
}

/** A call that failed and never worked in that run, and the one that worked right after it. */
function otherWays(runs: readonly OneRun[], digest: (s: string) => string): Finding[] {
  const found = new Map<string, { from: string; to: string; refs: string[] }>();
  for (const { id, steps } of runs) {
    const good = new Set(steps.filter((s) => s.isDone).map((s) => s.op));
    const pairs = new Map<string, { from: string; to: string }>();
    for (const [i, s] of steps.entries()) {
      if (s.isDone || good.has(s.op)) continue;
      const to = steps.slice(i + 1).find((x) => x.isDone)?.op;
      if (to !== undefined) pairs.set(`${s.op}\n${to}`, { from: s.op, to });
    }
    for (const [key, pair] of pairs) found.set(key, { ...pair, refs: [...(found.get(key)?.refs ?? []), id] });
  }
  return [...found]
    .filter(([, x]) => x.refs.length > 1)
    .map(([key, { from, to, refs }]) => ({
      ...{ kind: 'other_way', key: digest(`other_way\n${key}`), refs, count: refs.length },
      says: `${from} failed and ${to} worked after it, in ${refs.length} runs: ${ids(refs)}`,
    }));
}

/** The same steps one after another in several runs that followed no skill and no task. */
function series(r: Reader, runs: readonly OneRun[], digest: (s: string) => string): Finding[] {
  const isLed = r.prepare(
    'SELECT 1 FROM skill_loads WHERE run_id = ?1 UNION ALL SELECT 1 FROM task_runs WHERE run_id = ?1 LIMIT 1',
  );
  const found = new Map<string, { ops: string[]; refs: Set<string> }>();
  for (const { id, steps } of runs) {
    if (isLed.get([id]) !== undefined) continue;
    const ops = steps.filter((s) => s.isDone).flatMap((s, i, all) => (all[i - 1]?.op === s.op ? [] : [s.op]));
    for (let from = 0; from + SERIES.least <= ops.length; from++)
      for (let n = SERIES.least; n <= SERIES.most && from + n <= ops.length; n++) {
        const part = ops.slice(from, from + n);
        if (new Set(part).size < SERIES.least) continue;
        const key = part.join('\n');
        const one = found.get(key) ?? { ops: part, refs: new Set<string>() };
        one.refs.add(id);
        found.set(key, one);
      }
  }
  const often = [...found]
    .filter(([, x]) => x.refs.size >= SERIES.runs)
    .sort(([a, x], [b, y]) => y.ops.length - x.ops.length || y.refs.size - x.refs.size || (a < b ? -1 : 1));
  const kept: typeof often = [];
  // The longest stands for its parts.
  for (const one of often)
    if (!kept.some(([, k]) => [...one[1].refs].every((id) => k.refs.has(id)))) kept.push(one);
  return kept.map(([key, { ops, refs }]) => ({
    ...{ kind: 'series', key: digest(`series\n${key}`), refs: [...refs], count: refs.size },
    says: `The same steps without a skill in ${refs.size} runs, ${ops.join(' > ')}: ${ids([...refs])}`,
  }));
}

/** What a bot proposed itself and nobody used for 60 days. One that the owner wrote or changed is never named. */
function unused(
  r: Reader,
  at: Place & { now: number },
  o: Sources,
  digest: (s: string) => string,
): Finding[] {
  const root = `bots/${at.bot}/skills`;
  const view = o.home;
  const names = new Set((view?.list(root) ?? []).map((p) => p.slice(root.length + 1).split('/', 1)[0] ?? ''));
  const [uses, settings] = [usesOf(r, at.now), settingsOf(r)];
  return [...names].sort().flatMap((name): Finding[] => {
    const folder = `${root}/${name}`;
    const key = `skill:bot/${at.bot}:${name}`;
    const text = view?.read(`${folder}/SKILL.md`) ?? null;
    if (text === null || !SKILL_NAME.test(key) || settings.get(key)?.value?.enabled === false) return [];
    if (shownIn(spacesOfSkillText(text), o.spaces)?.includes(at.space) !== true) return [];
    const changes = changesOf(r, folder, 1000);
    const first = changes.at(-1);
    if (first === undefined || changes.some((c) => c.origin === 'owner' || c.proposalId === undefined))
      return [];
    const lastAt = Math.max(uses.get(key)?.lastAt ?? 0, changes[0]?.at ?? 0);
    if (at.now - lastAt < UNUSED_MS || at.now - first.at < LEAST_MS) return [];
    const runs = countRuns(r, at, lastAt);
    if (runs < LEAST_RUNS) return [];
    const recent = runsOf(r, at, lastAt).slice(-2);
    return [
      {
        ...{ kind: 'unused', key: digest(`unused\n${key}`), refs: recent.map((x) => x.id), count: runs },
        says: `The skill ${name} was not used for 60 days, in ${runs} runs. The last ones: ${ids(recent.map((x) => x.id))}`,
      },
    ];
  });
}

export interface Sources {
  home: HomeView | null;
  /** Where the bot works. */
  spaces: readonly string[];
}

/** What this bot could do better in this space, as code can see it. It asks no model and keeps no word (rules 20 and 21). */
export function collect(r: Reader, at: Place & { now: number }, o: Sources): Finding[] {
  const digest = digests(r);
  const since = at.now - WINDOW_MS;
  const runs = runsOf(r, at, since);
  return [
    ...corrected(r, at, correctionsOf(r, at.bot, at.space, since), digest),
    ...otherWays(runs, digest),
    ...series(r, runs, digest),
    ...unused(r, at, o, digest),
  ];
}

/** The rows of this bot and space, made anew. */
export function keepFindings(t: Tx, at: Place & { now: number }, found: readonly Finding[]): void {
  t.prepare('DELETE FROM learn_findings WHERE bot = ? AND space = ?').run([at.bot, at.space]);
  const put = t.prepare(
    'INSERT INTO learn_findings (bot, space, key, kind, refs, count, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  for (const f of found) put.run([at.bot, at.space, f.key, f.kind, JSON.stringify(f.refs), f.count, at.now]);
}
