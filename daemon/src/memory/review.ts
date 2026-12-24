import { stringify } from 'yaml';
import { draftOfFiles } from '../bots/file-proposals.ts';
import type { HomeRepo } from '../bots/home-repo.ts';
import type { Proposals } from '../bots/proposals.ts';
import { readSharing } from '../bots/space-files.ts';
import { XinuError } from '../errors.ts';
import type { Tx } from '../store/index.ts';
import type { Ledger } from './ledger.ts';
import { type SensitiveKind, predicateOf } from './predicates.ts';

const DAY = 86_400_000;
/** Contracts, section 11, and R-274. */
export const UNWANTED_MS = 30 * DAY;
const OFFER_MS = 7 * DAY;
const TIMES = 3;

export interface ReviewParts {
  home: HomeRepo;
  proposals: Proposals;
  ledger: Ledger;
}

/** Every day at eight, by code alone: what nobody wanted goes, and at most one thing a week is offered (rules 21, 38). */
export function review(t: Tx, p: ReviewParts, now: number): void {
  const old = t
    .prepare(
      `SELECT id FROM proposals WHERE state = 'open' AND kind IN ('fact', 'memory_file')
         AND coalesce(last_wanted_at, created_at) <= ?`,
    )
    .all([now - UNWANTED_MS]);
  for (const { id } of old) p.proposals.lapse(t, String(id));
  t.prepare('DELETE FROM recall_log WHERE created_at <= ?').run([now - UNWANTED_MS]);
  offerPreference(t, p, now);
}

/** A preference that two bots or more needed in five sessions or more is offered for the owner's sheet, once. */
function offerPreference(t: Tx, p: ReviewParts, now: number): void {
  const before = t
    .prepare("SELECT 1 AS n FROM memory_audit WHERE op = 'sheet_offer' AND created_at > ? LIMIT 1")
    .get([now - OFFER_MS]);
  if (before !== undefined) return;
  const row = t
    .prepare(
      `SELECT f.id, f.value FROM recall_log l JOIN runs r ON r.id = l.run_id, json_each(l.items) i
         JOIN facts f ON f.id = i.value ->> 'ref'
       WHERE l.created_at > ? AND f.kind = 'preference' AND f.valid_to IS NULL AND f.sensitivity = 'normal'
         AND f.origin = 'owner' AND f.known_to IS NULL
         AND NOT EXISTS (SELECT 1 FROM memory_audit a WHERE a.op = 'sheet_offer' AND a.target = f.id)
       GROUP BY f.id HAVING count(DISTINCT r.bot) >= 2 AND count(DISTINCT (
         SELECT s.session_id FROM steps s WHERE s.run_id = r.id AND s.session_id IS NOT NULL LIMIT 1)) >= 5
       ORDER BY count(*) DESC, f.id LIMIT 1`,
    )
    .get([now - UNWANTED_MS]);
  if (row === undefined) return;
  const [id, value] = [String(row['id']), String(row['value'])];
  p.ledger.audit(t, { op: 'sheet_offer', target: id, origin: 'system' });
  const path = 'owner/PROFILE.md';
  const text = p.home.view(t)?.read(path) ?? '';
  const files = [{ path, text: `${text.trimEnd()}${text.trim() === '' ? '' : '\n'}- ${value}\n` }];
  propose(t, p, {
    ...{ ...draftOfFiles(t, p.home, files), kind: 'memory_file', source: { factId: id } },
    oneLine: `Several bots needed this: "${value}". Put it on your sheet, which every bot reads first?`,
  });
}

/**
 * When the owner has let all bots know three things of one sensitive kind in one space, or kept three from them, the
 * rule behind it is offered once (rule 37). It holds for new things only.
 */
export function offerSharing(t: Tx, p: ReviewParts, spaceName: (space: string) => string): void {
  const rows = t
    .prepare(
      `SELECT f.space, f.predicate, x.value ->> 'knownTo' IS NULL AS wide, count(DISTINCT f.id) AS n
       FROM memory_audit a, json_each(a.after) x JOIN facts f ON f.id = x.key
       WHERE a.op = 'audience' AND a.target ->> 'cause' = 'owner' AND f.sensitivity = 'sensitive'
       GROUP BY f.space, f.predicate, wide`,
    )
    .all();
  const times = new Map<string, number>();
  for (const r of rows) {
    const kind = predicateOf(String(r['predicate']))?.sensitive ?? null;
    if (kind === null || typeof r['space'] !== 'string') continue;
    const key = `${r['space']} ${kind} ${r['wide'] === 1 ? 'all' : 'told'}`;
    times.set(key, (times.get(key) ?? 0) + Number(r['n']));
  }
  for (const [key, n] of times) {
    const [space = '', kind = '', to = ''] = key.split(' ') as [string, SensitiveKind, 'all' | 'told'];
    const path = `spaces/${space}/sharing.yaml`;
    const now = readSharing(p.home.view(t)?.read(path) ?? null);
    const before = t
      .prepare("SELECT 1 AS n FROM memory_audit WHERE op = 'sharing_offer' AND target = ?")
      .get([key]);
    if (n < TIMES || now[kind as SensitiveKind] === to || before !== undefined) continue;
    p.ledger.audit(t, { op: 'sharing_offer', target: key, origin: 'system' });
    const files = [{ path, text: stringify({ kinds: { ...now, [kind]: to } }) }];
    const what = KINDS[kind as SensitiveKind];
    propose(t, p, {
      ...{ ...draftOfFiles(t, p.home, files), kind: 'home_edit', source: {} },
      oneLine:
        to === 'all'
          ? `Share ${what} with all bots in ${spaceName(space)} from now on?`
          : `Keep ${what} in ${spaceName(space)} with the bot you tell from now on?`,
    });
  }
}
const KINDS: Readonly<Record<SensitiveKind, string>> = {
  ...{ health: 'health matters', money: 'money matters', identity: 'papers and numbers of yours' },
  ...{ address: 'addresses', other_people: 'private details of other people' },
};

type Offered = Omit<Parameters<Proposals['queue']>[1], 'origin' | 'tainted'>;
function propose(t: Tx, p: ReviewParts, d: Offered): void {
  try {
    t.savepoint(() => p.proposals.queue(t, { ...d, origin: 'system', tainted: false }));
  } catch (e) {
    // The owner did not want it before.
    if (!(e instanceof XinuError) || e.code !== 'conflict') throw e;
  }
}
