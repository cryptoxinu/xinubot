import { randomUUID } from 'node:crypto';
import type { JsonObject } from '@xinu/proto';
import type { Host } from '../../host.ts';
import type { EventRow } from '../../store/index.ts';
import { isHeld } from '../held.ts';
import { Visibility } from '../private.ts';
import type { Apns, ApnsAnswer } from './apns.ts';

/** Steps are told at most this often. That a run waits for the owner, goes on or ends is told at once. */
export const STEP_MS = 30_000;
/** After so long without a word the phone itself says that this is old. */
export const STALE_MS = 15 * 60_000;
/** A run that is well but at one long step is told of again before that. */
const ALIVE_MS = 10 * 60_000;
/** The system of the phone takes an activity away after eight hours. It ends in good order before that. */
export const LONGEST_MS = 7.5 * 60 * 60_000;
/** How long the last word stays to be seen, and how long it is tried to say it. */
export const FAREWELL_MS = 15 * 60_000;
/**
 * So long Apple keeps the last word for a phone that is switched off or has no connection. It is said once, and without it
 * the lock screen would show a run at work that is over. The system takes every activity away by then.
 */
export const LAST_WORD_MS = 12 * 60 * 60_000;
/** Swift counts the seconds of a date from the first day of 2001. */
const SWIFT_EPOCH_MS = Date.UTC(2001, 0, 1);

const GOES_ON: ReadonlySet<string> = new Set(['queued', 'running', 'needs_owner']);
/** The run waits, and not for the owner. */
const NOT_FOR_OWNER: ReadonlySet<string> = new Set(['child', 'limit']);

/** What the lock screen of a phone follows: one run at one address, which the phone gave when the owner tapped "Follow". */
interface Followed {
  deviceId: string;
  token: string;
  environment: string;
  topic: string;
  runId: string;
  since: number;
}
/** Codes and numbers. The title stands on the phone already, and no word of a talk goes this way (rule 46). */
interface Stand {
  state: string;
  stepsDone: number;
}
interface Told extends Stand {
  at: number;
}

/**
 * Keeps the activities on the phones up to date. Where a run stands is read from its rows each time, so nothing has to be
 * kept over a restart, and a push that got lost is made up for by the next one. No run waits for this.
 */
export class Activities {
  readonly #h: () => Host;
  readonly #apns: Apns;
  readonly #told = new Map<string, Told>();
  /** Since when this one is over and Apple has not taken its last word. */
  readonly #over = new Map<string, number>();
  #timer: { cancel(): void } | null = null;
  #work: Promise<void> | null = null;
  #again = false;
  #open = false;

  constructor(o: { host: () => Host; apns: Apns }) {
    this.#h = o.host;
    this.#apns = o.apns;
  }

  begin(): void {
    this.#open = true;
    this.look();
  }

  async close(): Promise<void> {
    this.#open = false;
    this.#timer?.cancel();
    this.#timer = null;
    await this.#work;
    this.#told.clear();
    this.#over.clear();
  }

  saw(rows: readonly EventRow[]): void {
    if (rows.some((e) => e.type === 'run.state')) this.look();
  }

  /** A phone has begun to follow, or something changed. */
  look(): void {
    if (!this.#open) return;
    if (this.#work !== null) {
      this.#again = true;
      return;
    }
    this.#timer?.cancel();
    this.#timer = null;
    this.#work = this.#round()
      .catch((e: unknown) => {
        this.#h().log.error('push.activities', e);
        return true;
      })
      .then((isFollowed) => {
        this.#work = null;
        if (!this.#open) return;
        if (this.#again) {
          this.#again = false;
          this.look();
        } else if (isFollowed) this.#timer = this.#h().clock.setTimer(STEP_MS, () => this.look());
      });
  }

  /** Whether anything is still followed. */
  async #round(): Promise<boolean> {
    const all = this.#followed();
    for (const f of all) {
      if (!this.#open) return true;
      await this.#tell(f);
    }
    const addresses = new Set(all.map((f) => f.token));
    for (const kept of [this.#told, this.#over])
      for (const token of kept.keys()) if (!addresses.has(token)) kept.delete(token);
    return all.length > 0;
  }

  #followed(): Followed[] {
    return this.#h().store.readTx((r) =>
      r
        .prepare(
          `SELECT p.* FROM push_tokens p JOIN devices d ON d.id = p.device_id AND d.state = 'enrolled'
           WHERE p.kind = 'live_activity' AND p.run_id IS NOT NULL ORDER BY p.created_at`,
        )
        .all([])
        .map((row) => ({
          ...{ deviceId: String(row['device_id']), token: String(row['token']) },
          ...{ environment: String(row['environment']), topic: String(row['topic']) },
          ...{ runId: String(row['run_id']), since: Number(row['created_at']) },
        })),
    );
  }

  /** Null: the address has expired, nobody follows it any more, there is no such run, or it is not for this device. */
  #stand(f: Followed): Stand | null {
    return this.#h().store.readTx((r) => {
      // The owner may have tapped "Stop following" while Apple was told of another one.
      const isThere = r.prepare('SELECT 1 AS n FROM push_tokens WHERE token = ? AND run_id = ?');
      if (isThere.get([f.token, f.runId]) === undefined) return null;
      const row = r.prepare('SELECT thread_id, state, needs, ended_at FROM runs WHERE id = ?').get([f.runId]);
      if (row === undefined || isHeld(r, f.deviceId)) return null;
      // A call is followed by a run of its own, which has no worker: how the call stands is read in its place (R-697).
      const call = this.#h().optional('followedCall')?.(r, f.runId) ?? null;
      const run =
        call === null ? row : { ...row, state: call.state, needs: call.needs, ended_at: call.endedAt };
      // The engine keeps the end across a restart. Never retry an expired address, even if Apple is back.
      const ended = run['ended_at'];
      if (typeof ended === 'number' && this.#h().clock.now() - ended >= FAREWELL_MS) return null;
      if (!new Visibility(r, f.deviceId).thread(String(run['thread_id']))) return null;
      const steps = r
        .prepare("SELECT count(*) AS n FROM steps WHERE run_id = ? AND kind = 'tool' AND status = 'done'")
        .get([f.runId]);
      const waits = NOT_FOR_OWNER.has(String(run['needs']));
      const state = run['state'] === 'needs_owner' && waits ? 'running' : String(run['state']);
      return { state, stepsDone: Number(steps?.['n'] ?? 0) };
    });
  }

  async #tell(f: Followed): Promise<void> {
    const stand = this.#stand(f);
    if (stand === null) return this.#forget(f);
    const now = this.#h().clock.now();
    if (now - f.since >= LONGEST_MS + FAREWELL_MS) return this.#forget(f);
    const last = this.#told.get(f.token);
    const isOver = !GOES_ON.has(stand.state) || now - f.since >= LONGEST_MS;
    const isDue =
      last === undefined ||
      last.state !== stand.state ||
      (last.stepsDone !== stand.stepsDone && now - last.at >= STEP_MS) ||
      now - last.at >= ALIVE_MS;
    if (!isOver && !isDue) return;
    const answer = await this.#send(f, stand, isOver, now);
    if (answer === null || answer.was === 'again' || answer.was === 'cancelled') {
      // Without a key or a way to Apple the last word stays unsaid. The address does not wait for that (rule 44): the
      // phone says by itself that what it shows is old, and its system takes it away.
      if (isOver && this.#open && this.#hasWaited(f, now)) this.#forget(f);
      return;
    }
    if (isOver || answer.was === 'gone' || answer.was === 'refused') this.#forget(f);
    else this.#told.set(f.token, { ...stand, at: now });
  }

  /** Also bound the retries of a run without a recorded end, or one still running at the system limit. */
  #hasWaited(f: Followed, now: number): boolean {
    const since = this.#over.get(f.token) ?? now;
    this.#over.set(f.token, since);
    return now - since >= FAREWELL_MS;
  }

  /** Null: there is no key yet. The next round tries again. */
  async #send(f: Followed, stand: Stand, isOver: boolean, now: number): Promise<ApnsAnswer | null> {
    const seconds = (ms: number): number => Math.floor(ms / 1000);
    const aps: JsonObject = {
      ...{ timestamp: seconds(now), event: isOver ? 'end' : 'update' },
      'content-state': { ...stand, asOf: seconds(now - SWIFT_EPOCH_MS) },
      ...(isOver
        ? { 'dismissal-date': seconds(now + FAREWELL_MS) }
        : { 'stale-date': seconds(now + STALE_MS) }),
    };
    const isUrgent = isOver || this.#told.get(f.token)?.state !== stand.state;
    const answer = await this.#apns
      .send({
        ...{ environment: f.environment, token: f.token, topic: f.topic, id: randomUUID() },
        ...{ type: 'liveactivity', isQuiet: !isUrgent, payload: { aps } },
        expiresAt: now + (isOver ? LAST_WORD_MS : STALE_MS),
      })
      .catch(() => null);
    // Not the address, which names the phone at Apple.
    if (answer !== null)
      this.#h().log.info('push.activity', { deviceId: f.deviceId, runId: f.runId, was: answer.was });
    return answer;
  }

  #forget(f: Followed): void {
    this.#told.delete(f.token);
    this.#over.delete(f.token);
    this.#h().store.tx((t) =>
      t
        .prepare("DELETE FROM push_tokens WHERE token = ? AND kind = 'live_activity' AND run_id = ?")
        .run([f.token, f.runId]),
    );
  }
}
