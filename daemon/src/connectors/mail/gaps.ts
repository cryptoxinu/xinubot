import { putNotice } from '../../engine/health.ts';
import { type Reader, readRun } from '../../engine/rows.ts';
import { findRow, rootOf, stateOf } from '../../connections/rows.ts';
import type { Account } from '../../connections/types.ts';
import type { Clock } from '../../ports.ts';
import type { Store, Tx } from '../../store/index.ts';
import type { DigestGap } from '../../tools/cards/digest.ts';

// What the owner is told of new mail that starts nothing: times of which it was not looked at, and mails of which nobody can
// say whether they are new. Both stand in `cursors`, which goes with its account and with a restore.

const STREAM = 'mail.gaps';
/** Short names of the mails that the owner was told of, as nobody could say whether they are new. */
const IN_DOUBT = 'mail.in_doubt';
const MOST = 20;
interface Gap {
  from: number;
  to: number;
}

function keptIn<T>(r: Reader, id: string, stream: string): T[] {
  const row = r.prepare('SELECT position FROM cursors WHERE account_id = ? AND stream = ?').get([id, stream]);
  return row === undefined ? [] : (JSON.parse(String(row['position'])) as T[]);
}
const gapsOf = (r: Reader, id: string): Gap[] => keptIn(r, id, STREAM);
/** With the notice, in one transaction. */
function tell(
  t: Tx,
  p: { clock: Clock },
  a: Account,
  o: { stream: string; kept: readonly unknown[]; code: string; text: string },
): void {
  t.prepare(
    `INSERT INTO cursors (account_id, stream, position, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (account_id, stream) DO UPDATE SET position = excluded.position`,
  ).run([a.id, o.stream, JSON.stringify(o.kept.slice(-MOST)), p.clock.now()]);
  putNotice(t, {
    ...{ code: o.code, text: o.text },
    labels: { spaces: [a.space], private: true, untrusted: false, privateSources: [a.id] },
  });
}
/** Tells the owner of it, once however many automations wait for this mail. */
export function noteGap(p: { clock: Clock; store: () => Store }, a: Account, gap: Gap): void {
  p.store().tx((t) => {
    const known = gapsOf(t, a.id);
    if (findRow(t, a.id) === null || known.some((g) => g.from <= gap.to && gap.from <= g.to)) return;
    tell(t, p, a, {
      ...{ stream: STREAM, kept: [...known, gap] },
      ...{ code: 'mail_gap', text: gapText(a.label, gap) },
    });
  });
}
/**
 * Mails that came in so near to the moment from which new mail starts work that their time does not say on which side. They
 * start nothing, and the owner hears of each once. `name`: a short one, for no word of a mail is kept for it.
 */
export function noteInDoubt(
  p: { clock: Clock; store: () => Store },
  a: Account,
  mails: readonly { name: string; at: number }[],
): void {
  if (mails.length === 0) return;
  p.store().tx((t) => {
    const known = keptIn<string>(t, a.id, IN_DOUBT);
    const fresh = mails.filter((m) => !known.includes(m.name));
    const [first] = fresh;
    if (first === undefined || findRow(t, a.id) === null) return;
    tell(t, p, a, {
      ...{ stream: IN_DOUBT, kept: [...known, ...fresh.map((m) => m.name)] },
      ...{ code: 'mail_in_doubt', text: doubtText(a.label, first.at, fresh.length) },
    });
  });
}
const timeText = (at: number): string => `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
const doubtText = (label: string, at: number, n: number): string =>
  `${n === 1 ? 'A mail' : `${n} mails`} came into ${label} about when new mail began to start work there, at ${timeText(at)}. ` +
  `The time does not say whether before or after, so ${n === 1 ? 'it' : 'they'} started nothing. Look at your mailbox.`;
const gapText = (label: string, { from, to }: Gap): string =>
  `New mail of ${label} was not looked at from ${timeText(from)} to ${timeText(to)}. It is in your mailbox as always.`;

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
          return [...gapsOf(r, a.id), ...(shut.length === 0 ? [] : [{ from: since, to: p.clock.now() }])];
        })
        .filter((g) => g.from < to && from < g.to)
        .map((g) => ({ source: 'mail', ...g }));
    });
}
