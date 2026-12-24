import type { Disowned } from '../gateway/ports.ts';
import type { Tx } from '../store/index.ts';
import type { Forgetter } from './forget.ts';
import type { Ledger } from './ledger.ts';

const REASON = 'not_me';
const count = (n: number): string => (n === 1 ? 'one thing' : `${n} things`);

/**
 * Forgets what devices that were never the owner's have said, and all that was learnt from it: from their messages, from
 * the answers of the runs that heard them, and from what they typed in the memory sheet. A fact of the owner that one of
 * theirs had replaced holds again. The first step is in the caller's transaction, and the next start does the rest.
 */
export function takeBackMemory(
  t: Tx,
  p: { ledger: Ledger; forgetter: Pick<Forgetter, 'begin'> },
  { devices, runs }: Disowned,
): string[] {
  const said = idsOf(
    t,
    "SELECT id FROM messages WHERE role = 'owner' AND device_id IN (SELECT value FROM json_each(?))",
    devices,
  );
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
  const again = learnt.filter((id) => holdsAgain(t, p.ledger, id, theirs)).length;
  const refs = [...said, ...theirs];
  if (refs.length > 0) p.forgetter.begin(t, refs, REASON, { said: false });
  return [
    ...(theirs.size === 0 ? [] : [`Forgotten: ${count(theirs.size)} that memory had learnt from it.`]),
    ...(again === 0 ? [] : [`Known as before: ${count(again)} that it had changed.`]),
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
  if (was === undefined || was.scope !== now.scope) return false;
  ledger.restore(t, was.id, id);
  return true;
}
