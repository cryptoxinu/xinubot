import { putNotice } from '../../engine/health.ts';
import { type Reader, readRun } from '../../engine/rows.ts';
import { findRow, rootOf, stateOf } from '../../connections/rows.ts';
import type { Account } from '../../connections/types.ts';
import type { Clock } from '../../ports.ts';
import type { Store } from '../../store/index.ts';
import type { DigestGap } from '../../tools/cards/digest.ts';

// Times of which the mail was not looked at. They stand in `cursors`, which goes with its account and with a restore.

const STREAM = 'mail.gaps';
const MOST = 20;
interface Gap {
  from: number;
  to: number;
}

const gapsOf = (r: Reader, id: string): Gap[] => {
  const row = r.prepare('SELECT position FROM cursors WHERE account_id = ? AND stream = ?').get([id, STREAM]);
  return row === undefined ? [] : (JSON.parse(String(row['position'])) as Gap[]);
};
/** Tells the owner of it, once however many automations wait for this mail. */
export function noteGap(p: { clock: Clock; store: () => Store }, a: Account, gap: Gap): void {
  const now = p.clock.now();
  p.store().tx((t) => {
    const known = gapsOf(t, a.id);
    if (findRow(t, a.id) === null || known.some((g) => g.from <= gap.to && gap.from <= g.to)) return;
    t.prepare(
      `INSERT INTO cursors (account_id, stream, position, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (account_id, stream) DO UPDATE SET position = excluded.position`,
    ).run([a.id, STREAM, JSON.stringify([...known, gap].slice(-MOST)), now]);
    putNotice(t, {
      ...{ code: 'mail_gap', text: gapText(a.label, gap) },
      labels: { spaces: [a.space], private: true, untrusted: false, privateSources: [a.id] },
    });
  });
}
const timeText = (at: number): string => `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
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
