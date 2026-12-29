import type { HomeRepo } from '../bots/home-repo.ts';
import { XinuError } from '../errors.ts';
import { named } from '../gateway/card-lines.ts';
import { runsOfOrder } from '../engine/again.ts';
import type { Disowned } from '../gateway/ports.ts';
import { UNDONE } from '../gateway/under-question.ts';
import type { Tx } from '../store/index.ts';
import { type Forgetter, NOT_ME, linesGone } from './forget.ts';
import type { Ledger } from './ledger.ts';

const count = (n: number): string => (n === 1 ? 'one thing' : `${n} things`);

/**
 * Forgets what devices that were never the owner's have said, and all that was learnt from it: from their messages, from
 * the answers of the runs that heard them, and from what they typed in the memory sheet. A fact of the owner that one of
 * theirs had replaced holds again, and who knows a thing is as before. The first step is in the caller's transaction, and
 * the next start does the rest. The files of `home/` are only named: the owner may have written the same words there.
 */
export function takeBackMemory(
  t: Tx,
  p: { ledger: Ledger; forgetter: Pick<Forgetter, 'begin'>; home: () => HomeRepo },
  { devices, runs, deeds }: Disowned,
): string[] {
  const said = idsOf(
    t,
    "SELECT id FROM messages WHERE role = 'owner' AND device_id IN (SELECT value FROM json_each(?))",
    devices,
  );
  const knowing = knownAsBefore(t, p.ledger, [
    ...deeds.flatMap((d) => (d.route === 'POST /memory/audience' ? [d.what] : [])),
    ...idsOf(
      t,
      `SELECT id FROM memory_audit WHERE op = 'audience' AND target ->> 'messageId' IN (SELECT value FROM json_each(?))`,
      said,
    ),
    // Whoever asks a bot for a thing lets that bot know it, in the run of the question.
    ...idsOf(
      t,
      `SELECT DISTINCT a.id FROM json_each(?) s JOIN messages m ON m.id = s.value JOIN memory_audit a
         ON a.run_id IN ${runsOfOrder('m.run_id')} WHERE a.op = 'audience'`,
      said,
    ),
    ...idsOf(
      t,
      `SELECT a.id FROM (SELECT id, iif(op = 'audience', target ->> 'messageId', NULL) AS said FROM memory_audit) a
         JOIN json_each(?) d ON substr(a.said, 1, length(d.value) + 4) = 'op:' || d.value || ':'`,
      devices,
    ),
  ]);
  const learnt = [
    ...idsOf(t, 'SELECT id FROM facts WHERE source_msg IN (SELECT value FROM json_each(?))', said),
    ...idsOf(
      t,
      `SELECT f.id FROM messages m JOIN facts f ON f.source_msg = m.id
       WHERE m.role <> 'owner' AND m.run_id IN (SELECT value FROM json_each(?))`,
      runs,
    ),
    ...idsOf(
      t,
      `SELECT f.id FROM json_each(?) d JOIN facts f ON substr(f.source_msg, 1, length(d.value) + 4) = 'op:' || d.value || ':'`,
      devices,
    ),
  ].filter((id) => !p.ledger.isHidden(t, id));
  const theirs = new Set(learnt);
  const gone = forgottenBy(t, deeds, said);
  const view = p.home().view(t);
  const files = view === null ? [] : linesGone(t, view, [...theirs]).map((f) => f.path);
  const refs = [...said, ...theirs];
  if (refs.length > 0) p.forgetter.begin(t, refs, NOT_ME, { said: false });
  // Only now, as what is forgotten does not come back beside the one that holds again.
  const again = learnt.filter((id) => holdsAgain(t, p.ledger, id, theirs)).length;
  return [
    ...(theirs.size === 0 ? [] : [`Forgotten: ${count(theirs.size)} that memory had learnt from it.`]),
    ...(again === 0 ? [] : [`Known as before: ${count(again)} that it had changed.`]),
    ...(knowing.back === 0 ? [] : [`Known to the same bots as before: ${count(knowing.back)}.`]),
    ...(knowing.left === 0
      ? []
      : [`It had told other bots of ${count(knowing.left)}. You have changed that since, so look at it.`]),
    ...(files.length === 0
      ? []
      : [`These files hold words that it had said too, and stay as they are: ${named(files)}. Read them.`]),
    ...(gone.forgotten ? ['What it had forgotten is not brought back.'] : []),
    ...(gone.files.length === 0
      ? []
      : [`With it lines went from ${named(gone.files)}. The history of each has them.`]),
    ...(gone.undone === 0
      ? []
      : [`It brought back ${count(gone.undone)} that you had forgotten. Forget it again.`]),
  ];
}

const idsOf = (t: Tx, sql: string, of: readonly string[]): string[] =>
  t
    .prepare(sql)
    .all([JSON.stringify(of)])
    .map((x) => String(x['id']));

/** Puts the last fact back that was not theirs, where one of theirs stands now in its place. */
function holdsAgain(t: Tx, ledger: Ledger, id: string, theirs: ReadonlySet<string>): boolean {
  const now = ledger.read(t, id);
  if (now?.validTo !== null) return false;
  const was = ledger.before(t, id).find((f) => !theirs.has(f.id) && !ledger.isHidden(t, f.id));
  // One that went from every space to a single one was never this fact.
  if (was === undefined || was.scope !== now.scope || !ledger.canRestore(t, was.id, id)) return false;
  ledger.restore(t, was.id, id);
  return true;
}

/** Who knows a thing is again as it was, the last change first. `left`: what the owner has changed since. */
function knownAsBefore(t: Tx, ledger: Ledger, audits: readonly string[]): { back: number; left: number } {
  const all = idsOf(
    t,
    `SELECT id FROM memory_audit WHERE op = 'audience' AND after <> '{}' AND id IN (SELECT value FROM json_each(?))
     ORDER BY rowid DESC`,
    audits,
  );
  let [back, left] = [0, 0];
  for (const id of all)
    try {
      t.savepoint(() => ledger.undoAudience(t, id));
      back++;
    } catch (e) {
      // Changed since, or the fact is gone.
      if (!(e instanceof XinuError)) throw e;
      left++;
    }
  return { back, left };
}

/** What these devices had forgotten, in the sheet or in their words, and the files that lost lines with it. */
function forgottenBy(
  t: Tx,
  deeds: Disowned['deeds'],
  said: readonly string[],
): { forgotten: boolean; files: string[]; undone: number } {
  const all = deeds.flatMap((d) => (d.route === 'POST /memory/forget' ? [d.what] : []));
  const undone = all.filter((id) => id.startsWith(UNDONE)).map((id) => id.slice(UNDONE.length));
  const inWords = t
    .prepare(
      "SELECT target AS id FROM memory_audit WHERE op = 'forget' AND before IN (SELECT value FROM json_each(?))",
    )
    .all([JSON.stringify(said)])
    .map((x) => String(x['id']));
  // What it took back itself is as it was.
  const own = new Set([...all.filter((id) => !id.startsWith(UNDONE)), ...inWords]);
  const stands = idsOf(t, 'SELECT id FROM tombstones WHERE id IN (SELECT value FROM json_each(?))', [...own]);
  const files = t
    .prepare(
      `SELECT DISTINCT p.path FROM memory_audit a JOIN home_changes c ON c.change_id = a.after
         JOIN home_paths p ON p.n = c.n
       WHERE a.op = 'forget_done' AND a.target IN (SELECT value FROM json_each(?)) ORDER BY p.path`,
    )
    .all([JSON.stringify(stands)])
    .map((x) => String(x['path']));
  return { forgotten: stands.length > 0, files, undone: undone.filter((id) => !own.has(id)).length };
}
