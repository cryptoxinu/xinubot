import { noticeThread, putNotice } from '../../engine/health.ts';
import { type Reader, readRun } from '../../engine/rows.ts';
import { findRow, rootOf, stateOf } from '../../connections/rows.ts';
import type { Account } from '../../connections/types.ts';
import type { Clock } from '../../ports.ts';
import type { Watch } from '../../scheduler/triggers/port.ts';
import type { Store, Tx } from '../../store/index.ts';
import type { DigestGap } from '../../tools/cards/digest.ts';
import type { Why } from './news.ts';

// What the owner is told of new mail that starts nothing: times of which it was not looked at, and mails of which nobody can
// say whether they are new. Both stand in `cursors`, which goes with its account and with a restore. What no card could say,
// as there was no talk for it, is owed, and is said once there is one.

const GAPS = 'mail.gaps';
const IN_DOUBT = 'mail.in_doubt';
const MOST_GAPS = 20;
/** Far more than any mailbox has. Those of one look have one card, and nobody reads that many. */
const MOST_IN_DOUBT = 1000;
/** So long a mail that was told of is remembered. Its watch looks at none that is much older than its last look. */
const TOLD_MS = 24 * 60 * 60_000;

interface Gap {
  from: number;
  to: number;
}
interface Owed {
  /** No card says it yet. */
  owed?: true;
}
/** A mail that started nothing, as nobody could tell. `name`: a short one, for no word of a mail is kept for it. */
export interface InDoubt {
  name: string;
  /** When it came, as its service says. */
  at: number;
  why: Why;
}
/** `by`: the automation that waited for it, as another one can have begun its work with the same mail. */
type Kept = InDoubt & Owed & { by: string; noted: number; title?: string; space?: string };

interface Parts {
  clock: Clock;
  store: () => Store;
}

function keptIn<T extends object>(r: Reader, id: string, stream: string): T[] {
  const row = r.prepare('SELECT position FROM cursors WHERE account_id = ? AND stream = ?').get([id, stream]);
  const all = row === undefined ? [] : (JSON.parse(String(row['position'])) as unknown[]);
  // An older version kept names alone, of mails that were told of.
  return all.filter((x): x is T => typeof x === 'object');
}
function keep(t: Tx, { clock }: Parts, id: string, stream: string, all: readonly object[]): void {
  t.prepare(
    `INSERT INTO cursors (account_id, stream, position, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (account_id, stream) DO UPDATE SET position = excluded.position`,
  ).run([id, stream, JSON.stringify(all), clock.now()]);
}
const gapsOf = (r: Reader, id: string): (Gap & Owed)[] => keptIn(r, id, GAPS);
const inDoubtOf = (r: Reader, id: string): Kept[] => keptIn(r, id, IN_DOUBT);
const nameOf = (w: Watch): string => `${w.bot}/${w.slug}/${w.member}`;
function told<T extends Owed>(x: T): Omit<T, 'owed'> {
  const { owed: _, ...rest } = x;
  void _;
  return rest;
}

/**
 * Tells the owner what one automation has missed: each mail once, and a time that was not looked at once however many wait for
 * this mail. At each look, as something from before can be owed.
 */
export function tellMissed(
  p: Parts,
  a: Account,
  w: Watch,
  { gap, doubtful }: { gap: Gap | null; doubtful: readonly InDoubt[] },
): void {
  const by = nameOf(w);
  const isOwed = (r: Reader): boolean =>
    noticeThread(r, [a.space]) !== null &&
    (gapsOf(r, a.id).some((g) => g.owed === true) || inDoubtOf(r, a.id).some((m) => m.owed === true));
  if (gap === null && doubtful.length === 0 && !p.store().readTx(isOwed)) return;
  p.store().tx((t) => {
    if (findRow(t, a.id) === null) return;
    tellGaps(t, p, a, gap);
    tellInDoubt(t, p, a, { by, title: w.a.name, doubtful });
  });
}
/** In a talk of the space of this account, and in no other. False while there is none. */
function tell(t: Tx, a: Account, code: string, text: string): boolean {
  const threadId = noticeThread(t, [a.space]);
  if (threadId === null) return false;
  const labels = { spaces: [a.space], private: true, untrusted: false, privateSources: [a.id] };
  return putNotice(t, { code, text, labels, threadId }) !== null;
}
// Limit only the history of delivered notices. There is no deadline for a first conversation.
function retained<T extends Owed>(all: readonly T[], limit: number): T[] {
  return [...all.filter((m) => !m.owed).slice(-limit), ...all.filter((m) => m.owed)];
}

function tellGaps(t: Tx, p: Parts, a: Account, gap: Gap | null): void {
  const known = gapsOf(t, a.id);
  let all = known;
  if (gap !== null && !known.some((g) => g.from <= gap.from && gap.to <= g.to)) {
    const merged = { ...gap, owed: true as const };
    all = known.filter((g) => {
      if (g.to < gap.from || gap.to < g.from) return true;
      merged.from = Math.min(merged.from, g.from);
      merged.to = Math.max(merged.to, g.to);
      return false;
    });
    all.push(merged);
  }
  if (!all.some((g) => g.owed === true)) return;
  const kept: (Gap & Owed)[] = all.map((g) =>
    g.owed === true && tell(t, a, 'mail_gap', gapText(a.label, g)) ? told(g) : g,
  );
  keep(t, p, a.id, GAPS, retained(kept, MOST_GAPS));
}
function tellInDoubt(
  t: Tx,
  p: Parts,
  a: Account,
  watch?: { by: string; title: string; doubtful: readonly InDoubt[] },
): void {
  const noted = p.clock.now();
  const known = inDoubtOf(t, a.id).filter((m) => m.owed === true || m.noted > noted - TOLD_MS);
  const all = [...known];
  if (watch !== undefined) {
    const { by, title, doubtful } = watch;
    const names = new Set(known.filter((m) => m.by === by && m.title === title).map((m) => m.name));
    for (const m of doubtful)
      if (!names.has(m.name)) {
        names.add(m.name);
        all.push({ ...m, by, title, space: a.space, noted, owed: true });
      }
  }
  const pending = all.filter((m) => m.owed === true && (m.space ?? a.space) === a.space);
  const groups = Map.groupBy(pending, (m) => JSON.stringify([m.by, m.title, m.why]));
  const said = new Set<Kept>();
  for (const mails of groups.values()) {
    const [first] = mails;
    if (first === undefined) continue;
    const text = doubtText(first.title ?? 'An earlier automation', a.label, first.why, mails);
    if (tell(t, a, 'mail_in_doubt', text)) {
      for (const m of mails) said.add(m);
    }
  }
  if (all.length === known.length && said.size === 0) return;
  const kept: Kept[] = all.map((m) => (said.has(m) ? told(m) : m));
  keep(t, p, a.id, IN_DOUBT, retained(kept, MOST_IN_DOUBT));
}

/** A watch can have been removed by the time the first conversation opens. */
export function resumeNotices(p: Parts): void {
  const ids = p
    .store()
    .readTx((r) =>
      r.prepare('SELECT DISTINCT account_id FROM cursors WHERE stream IN (?, ?)').all([GAPS, IN_DOUBT]),
    );
  if (ids.length === 0) return;
  p.store().tx((t) => {
    for (const row of ids) {
      const a = findRow(t, String(row['account_id']));
      if (a === null || noticeThread(t, [a.space]) === null) continue;
      tellGaps(t, p, a, null);
      tellInDoubt(t, p, a);
    }
  });
}
const timeText = (at: number): string => `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
const WHY: Readonly<Record<Why, [one: string, more: string]>> = {
  time: [
    'It came at about the time from which new mail counts, and nobody can say whether before or after.',
    'They came at about the time from which new mail counts, and nobody can say whether before or after.',
  ],
  alike: [
    'It looks the same as one that came before, and nobody can say whether it is another one.',
    'Each looks the same as one that came before, and nobody can say whether it is another one.',
  ],
  unread: [
    'The mail service did not finish confirming it before work was due to start.',
    'The mail service did not finish confirming them before work was due to start.',
  ],
  replacement: [
    'It moved or disappeared, and a message that looks like it could not be confirmed as the same mail.',
    'They moved or disappeared, and no unique matching copies could be confirmed.',
  ],
  moved: [
    'It is not where it was, and not every folder could be looked through.',
    'They are not where they were, and not every folder could be looked through.',
  ],
};
function doubtText(title: string, label: string, why: Why, mails: readonly InDoubt[]): string {
  const [one, more] = WHY[why];
  const first = timeText(mails.reduce((at, m) => Math.min(at, m.at), Infinity));
  const what =
    mails.length === 1
      ? `a mail that came into ${label} at ${first}. ${one}`
      : `${mails.length} mails that came into ${label}, the first at ${first}. ${more}`;
  return `“${title}” started nothing for ${what} Look at your mailbox.`;
}
const gapText = (label: string, { from, to }: Gap): string =>
  `New mail of ${label} from ${timeText(from)} to ${timeText(to)} was not looked at by every automation that waits for it. ` +
  'It is in your mailbox as always.';

/** What a digest of this run cannot say of mail: an account that cannot be read now, and what lay too far back (rule 34). */
export function mailGaps(p: { clock: Clock; store: () => Store }) {
  return (runId: string, from: number, to: number): DigestGap[] =>
    p.store().readTx((r) => {
      const { space } = readRun(r, runId);
      return r
        .prepare("SELECT id FROM accounts WHERE kind = 'mail' AND space = ? AND state <> 'removing'")
        .all([space])
        .flatMap((x) => {
          const a = findRow(r, String(x['id']));
          if (a === null) return [];
          const root = rootOf(r, a);
          const shut = [a, root].filter((y) => y.state !== 'ok' || y.paused);
          // Since when the owner paused it is not written down, so all of the time counts as missing.
          const since = shut.some((y) => y.paused) ? from : Math.min(...shut.map((y) => stateOf(y).since));
          return [
            ...gapsOf(r, a.id).map(told),
            ...(shut.length === 0 ? [] : [{ from: since, to: p.clock.now() }]),
          ];
        })
        .filter((g) => g.from < to && from < g.to)
        .map((g) => ({ source: 'mail', ...g }));
    });
}
