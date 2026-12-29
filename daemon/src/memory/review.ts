import { stringify } from 'yaml';
import { draftOfFiles } from '../bots/file-proposals.ts';
import type { HomeFile, HomeRepo } from '../bots/home-repo.ts';
import type { Proposals } from '../bots/proposals.ts';
import type { Roster } from '../bots/roster.ts';
import { readSharing } from '../bots/space-files.ts';
import { ownerZone } from '../engine/zone.ts';
import { dayIn } from './dates.ts';
import { isSettled } from './now.ts';
import { noticeThread } from '../engine/health.ts';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import { NONE } from '../tools/labels.ts';
import type { Ledger } from './ledger.ts';
import { question } from './pass/apply.ts';
import { type SensitiveKind, predicateOf } from './predicates.ts';
import type { Fact } from './types.ts';

const DAY = 86_400_000;
/** Contracts, section 11, and R-274. */
export const UNWANTED_MS = 30 * DAY;
const OFFER_MS = 7 * DAY;
const JUMP_MS = 2 * DAY;
/** From one run at eight to the next, also when an hour of the night is left out. */
const A_DAY_MS = 22 * 3_600_000;
const TIMES = 3;

/** Tells days that passed from a time of day that was set: what goes after 30 days goes by days that passed. */
export class RealDays {
  readonly #clock: Clock;
  #seen: { at: number; elapsed: number };
  /** After a jump: until when nothing goes. */
  #until = 0;

  constructor(clock: Clock) {
    this.#clock = clock;
    this.#seen = { at: clock.now(), elapsed: clock.elapsed() };
  }

  /** At a start: when the last run was. Nobody can say what passed since, so after a long stop one run is left out. */
  startFrom(at: number): void {
    this.#seen = { at, elapsed: this.#clock.elapsed() };
  }

  /** Whether the time of day has moved as far as time has passed, and has done so for a day. Asked once in each run. */
  isOrdinary(): boolean {
    const now = { at: this.#clock.now(), elapsed: this.#clock.elapsed() };
    const ahead = now.at - this.#seen.at - (now.elapsed - this.#seen.elapsed);
    this.#seen = now;
    if (ahead >= JUMP_MS) this.#until = now.elapsed + A_DAY_MS;
    return now.elapsed >= this.#until;
  }
}

export interface ReviewParts {
  home: HomeRepo;
  roster: Roster;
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
  const today = dayIn(now, ownerZone(t));
  const row = t
    .prepare(
      `SELECT f.id, f.subject, f.predicate, f.value, f.scope, f.space, json_group_array(DISTINCT r.bot) AS bots FROM recall_log l JOIN runs r ON r.id = l.run_id, json_each(l.items) i
         JOIN facts f ON f.id = i.value ->> 'ref'
       WHERE l.created_at > ? AND f.kind = 'preference' AND f.valid_to IS NULL AND f.sensitivity = 'normal'
         AND f.origin = 'owner' AND f.known_to IS NULL AND f.unsure = 0
         AND NOT EXISTS (SELECT 1 FROM memory_audit a WHERE a.op = 'sheet_offer' AND a.target = f.id)
       GROUP BY f.id HAVING count(DISTINCT r.bot) >= 2 AND count(DISTINCT (
         SELECT s.session_id FROM steps s WHERE s.run_id = r.id AND s.session_id IS NOT NULL LIMIT 1)) >= 5
       ORDER BY count(*) DESC, f.id`,
    )
    .all([now - UNWANTED_MS])
    .find((x) => {
      const f = { id: String(x['id']), subject: String(x['subject']), predicate: String(x['predicate']) };
      return isSettled(t, f, today);
    });
  if (row === undefined) return;
  const [id, value] = [String(row['id']), String(row['value'])];
  p.ledger.audit(t, { op: 'sheet_offer', target: id, origin: 'system' });
  if (row['scope'] !== 'owner') {
    const bots = JSON.parse(String(row['bots'])) as string[];
    askWhere(t, p, { id, value, space: String(row['space']), bots });
    return;
  }
  const files = [withLine(t, p, PROFILE, value)];
  propose(t, p, {
    ...{ ...draftOfFiles(t, p, files), kind: 'memory_file', source: { factId: id } },
    oneLine: `Several bots needed this: "${value}". Put it on your sheet, which every bot reads first?`,
  });
}

const PROFILE = 'owner/PROFILE.md';
const withLine = (t: Tx, p: Pick<ReviewParts, 'home'>, path: string, line: string): HomeFile => {
  const text = p.home.view(t)?.read(path) ?? '';
  return { path, text: `${text.trimEnd()}${text.trim() === '' ? '' : '\n'}- ${line}\n` };
};

/** It was said in one space, and the owner's sheet is read in all of them: that is for the owner to say, and comes second. */
function askWhere(
  t: Tx,
  p: ReviewParts,
  f: { id: string; value: string; space: string; bots: string[] },
): void {
  const threadId = noticeThread(t, [f.space]);
  if (threadId === null) return;
  const name = spaceName(f.space);
  const options = {
    [`Only in ${name}`]: f.bots.map((b) => `bots/${b}/memory/${f.space}/MEMORY.md`),
    'In every space': [PROFILE],
  };
  question(
    t,
    p.ledger,
    { threadId, labels: { ...NONE, spaces: [f.space] } },
    `Several bots needed this, which you said in ${name}: "${f.value}". Should they always have it in mind? Your own sheet is read in every space.`,
    [...Object.keys(options), 'Leave it as it is'],
    { do: 'sheet', options, ref: f.id },
  );
}
/** What the owner has just wanted on pages that a bot begins with. */
export function note(t: Tx, home: HomeRepo, f: Fact, pages: string[], deviceId: string): void {
  const view = home.view(t);
  const files = pages
    .filter((path) => path === PROFILE || view?.read(path.replace(/memory\/.*$/, 'BOT.yaml')) != null)
    .map((path) => withLine(t, { home }, path, f.value));
  if (files.length > 0)
    home.commitIn(t, { verb: 'edit', actor: { kind: 'owner', deviceId }, origin: 'owner', files });
}

/**
 * When the owner has let all bots know three things of one sensitive kind in one space, or kept three from them, the
 * rule behind it is offered once (rule 37). It holds for new things only.
 */
export function offerSharing(t: Tx, p: ReviewParts): void {
  const rows = t
    .prepare(
      `SELECT space, predicate, known_to IS NULL AS wide FROM facts
       WHERE known_by = 'owner' AND sensitivity = 'sensitive' AND scope = 'space:' || space ORDER BY n DESC LIMIT 500`,
    )
    .all();
  // The last ones of each kind, newest first: the owner may have changed their mind.
  const words = new Map<string, boolean[]>();
  for (const r of rows) {
    const kind = predicateOf(String(r['predicate']))?.sensitive ?? null;
    if (kind === null) continue;
    const key = `${String(r['space'])} ${kind}`;
    const last = words.get(key) ?? [];
    if (last.length < TIMES) words.set(key, [...last, r['wide'] === 1]);
  }
  for (const [of, last] of words) {
    if (last.length < TIMES || new Set(last).size > 1) continue;
    const [space = '', kind = ''] = of.split(' ') as [string, SensitiveKind];
    const to = last[0] === true ? 'all' : 'told';
    const key = `${of} ${to}`;
    const path = `spaces/${space}/sharing.yaml`;
    const now = readSharing(p.home.view(t)?.read(path) ?? null);
    const before = t
      .prepare("SELECT 1 AS n FROM memory_audit WHERE op = 'sharing_offer' AND target = ?")
      .get([key]);
    if (now[kind as SensitiveKind] === to || before !== undefined) continue;
    p.ledger.audit(t, { op: 'sharing_offer', target: key, origin: 'system' });
    const files = [{ path, text: stringify({ kinds: { ...now, [kind]: to } }) }];
    const what = KINDS[kind as SensitiveKind];
    propose(t, p, {
      ...{ ...draftOfFiles(t, p, files), kind: 'home_edit', source: {} },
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

const spaceName = (space: string): string => space.charAt(0).toUpperCase() + space.slice(1);

type Offered = Omit<Parameters<Proposals['queue']>[1], 'origin' | 'tainted'>;
function propose(t: Tx, p: ReviewParts, d: Offered): void {
  try {
    t.savepoint(() => p.proposals.queue(t, { ...d, origin: 'system', tainted: false }));
  } catch (e) {
    // The owner did not want it before.
    if (!(e instanceof XinuError) || e.code !== 'conflict') throw e;
  }
}
