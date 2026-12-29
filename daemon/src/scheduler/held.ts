import type { HeldRequest, UpcomingFiring } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { ownerZone } from '../engine/zone.ts';
import { readMeta, writeMeta } from '../gateway/meta.ts';
import { Visibility } from '../gateway/private.ts';
import type { Row, Tx } from '../store/index.ts';
import { alarmed, soundOf } from './alarm-rows.ts';
import type { AutomationId } from './automation.ts';
import type { Parts } from './parts.ts';
import type { ReminderRows } from './reminder-form.ts';
import { firingIdOf, reminderOf } from './reminder-job.ts';
import type { Reminders } from './reminders.ts';
import { type Occurrence, findAutomation, occurrencesWhere } from './rows.ts';
import { revOf, upcoming } from './upcoming.ts';
import { timeWords } from './words.ts';

const MINUTE = 60_000;
const DAY_MS = 24 * 60 * MINUTE;
/** A list has no more than this. */
const MOST_MS = 31 * DAY_MS;
/** A device that rings only when nothing came from here waits for so long. The app has the same time. */
export const BACKUP_MS = 90_000;
/** More than a device can hold, and what it holds is all that is asked for. */
const ALL = 1000;

/** A firing that a device says by itself and that is wrong by now. */
export interface Outdated {
  firingId: string;
  /** When it rings there. */
  dueAt: number;
  /** What the device took from a list that is older than this event is wrong. A newer list has it right. */
  before: number;
}
/** Which device says a firing itself, so that it gets no push for it (R-449), and what of it is no longer right (R-612). */
export interface HeldFirings {
  speaks(deviceId: string, firing: { firingId: string; text: string; dueAt: number }): boolean;
  /** What it said that it holds may be lost there, so from now on the daemon speaks at once. */
  distrust(t: Tx, deviceId: string): void;
  /**
   * Looks at what the device holds of this reminder, which has changed, and keeps in mind what is wrong of it. Null: of all,
   * without what is known to be wrong already.
   */
  outdated(t: Tx, deviceId: string, of: AutomationId | null): Outdated[];
  /** The same of one firing, while the device has not said that it knows. Else null. */
  waits(r: Reader, deviceId: string, firingId: string): Outdated | null;
  /** It said so. */
  knows(t: Tx, deviceId: string, firingIds: readonly string[]): void;
  /** What is true in the place of what rang there. Null when that was right after all. */
  instead(r: Reader, deviceId: string, firingId: string): string | null;
}
declare module '../host.ts' {
  interface PortMap {
    heldFirings: HeldFirings;
  }
}

const outdatedOf = (row: Row): Outdated => ({
  ...{ firingId: String(row['firing_id']), dueAt: Number(row['due_at']) },
  before: Number(row['outdated_since']),
});

/** What a device was given to hold and has not spoken of since: the newest of those lists, and each firing with its time. */
type Given = { seq: number; firings: Record<string, number> };

/** Hears which firings a device has rung by itself. */
type Rang = (t: Tx, deviceId: string, firingIds: readonly string[]) => void;

export class Held implements HeldFirings {
  readonly #p: Parts;
  readonly #reminders: Pick<Reminders, 'nextAt' | 'about'>;
  readonly #rows: () => ReminderRows | null;
  readonly #rang: Rang;
  readonly #doubt: (t: Tx, deviceId: string) => void;

  constructor(
    p: Parts,
    o: {
      reminders: Pick<Reminders, 'nextAt' | 'about'>;
      rows: () => ReminderRows | null;
      rang?: Rang;
      /** What is not trusted any more of the notices there is not trusted of the alarms either. */
      doubt?: (t: Tx, deviceId: string) => void;
    },
  ) {
    this.#p = p;
    this.#reminders = o.reminders;
    this.#rows = o.rows;
    this.#rang = o.rang ?? (() => undefined);
    this.#doubt = o.doubt ?? (() => undefined);
  }

  speaks(deviceId: string, { firingId, text, dueAt }: { firingId: string; text: string; dueAt: number }) {
    return this.#p.store().readTx(
      (r) =>
        r
          .prepare(
            `SELECT 1 AS n FROM held_firings WHERE device_id = ? AND firing_id = ? AND rev = ?
             AND is_backup = 0 AND outdated_since IS NULL`,
          )
          .get([deviceId, firingId, revOf(text, dueAt)]) !== undefined,
    );
  }

  distrust(t: Tx, deviceId: string): void {
    // The rows stay: what is wrong of them is still to be taken away there.
    t.prepare('UPDATE held_firings SET is_backup = 1 WHERE device_id = ?').run([deviceId]);
    this.#doubt(t, deviceId);
  }

  /**
   * What comes of these reminders after `from`, as this device may know it: the `rev` and the time of each firing. What a phone
   * has set as an alarm no other device holds any more (R-641).
   */
  #stands(
    r: Reader,
    deviceId: string,
    of: readonly AutomationId[],
    o: { from: number; to?: number },
  ): Map<string, { rev: string; at: number }> {
    const seen = new Visibility(r, deviceId);
    const all = upcoming(this.#p, r, {
      ...{ ...o, limit: ALL, of: new Set(of.map((x) => `${x.bot}/${x.slug}`)), rows: this.#rows() },
      ...{ sees: (id) => seen.thread(id), but: alarmed(r, deviceId) },
    });
    return new Map(all.map((f) => [f.firingId, { rev: f.rev, at: f.at }]));
  }

  outdated(t: Tx, deviceId: string, of: AutomationId | null): Outdated[] {
    const start = of === null ? '' : firingIdOf(of, '');
    const now = this.#p.clock.now();
    const held = t
      .prepare(
        `SELECT * FROM held_firings WHERE device_id = ?1 AND substr(firing_id, 1, ?2) = ?3 AND due_at > ?4
         AND (?2 > 0 OR outdated_since IS NULL) ORDER BY due_at, firing_id`,
      )
      .all([deviceId, start.length, start, now]);
    const last = held.at(-1);
    if (last === undefined) return [];
    const all = held.flatMap((h) => reminderOf(String(h['firing_id'])) ?? []);
    const stands = this.#stands(t, deviceId, all, { from: now - MINUTE, to: Number(last['due_at']) });
    const wrong = held.filter((h) => {
      const firingId = String(h['firing_id']);
      const id = reminderOf(firingId);
      // One that waits there for a word from here has had it.
      return stands.get(firingId)?.rev !== h['rev'] && (id === null || this.#came(t, id) === null);
    });
    const before = Number(t.prepare('SELECT ifnull(max(seq), 0) AS n FROM events').get()?.['n']);
    const mark = t.prepare(
      'UPDATE held_firings SET outdated_since = ? WHERE device_id = ? AND firing_id = ?',
    );
    return wrong.map((h) => {
      mark.run([before, deviceId, String(h['firing_id'])]);
      return outdatedOf({ ...h, outdated_since: before });
    });
  }

  waits(r: Reader, deviceId: string, firingId: string): Outdated | null {
    const row = r
      .prepare(
        `SELECT * FROM held_firings
         WHERE device_id = ? AND firing_id = ? AND outdated_since IS NOT NULL AND due_at IS NOT NULL`,
      )
      .get([deviceId, firingId]);
    return row === undefined ? null : outdatedOf(row);
  }

  knows(t: Tx, deviceId: string, firingIds: readonly string[]): void {
    t.prepare(
      `DELETE FROM held_firings WHERE device_id = ? AND outdated_since IS NOT NULL
       AND firing_id IN (SELECT value FROM json_each(?))`,
    ).run([deviceId, JSON.stringify(firingIds)]);
  }

  instead(r: Reader, deviceId: string, firingId: string): string | null {
    const [id, wrong] = [reminderOf(firingId), this.waits(r, deviceId, firingId)];
    if (id === null || wrong === null || soundOf(r, firingId) !== null) return null;
    // With other words it comes from here, in the place of the old one.
    if (
      this.#came(r, id) !== null ||
      this.#stands(r, deviceId, [id], { from: wrong.dueAt - DAY_MS }).has(firingId)
    )
      return null;
    const s = findAutomation(r, id);
    const seen = new Visibility(r, deviceId);
    if (s === null || ![s.threadId, s.originThread].every((x) => x === null || seen.thread(x)))
      return 'This reminder does not come any more.';
    const { text, last } = this.#reminders.about(r, s);
    const name = text === null ? 'This reminder' : `“${text}”`;
    const next = s.holds.length > 0 ? null : this.#reminders.nextAt(r, s);
    const what =
      last === 'removed'
        ? 'was removed'
        : last === 'over'
          ? 'is done'
          : s.enabled
            ? 'does not come now'
            : 'is over';
    return next === null
      ? `${name} ${what}.`
      : `${name} ${what}. The next time is ${timeWords(next, ownerZone(r))}.`;
  }

  /** The firing itself when it has come; null for one that waits, was left out or is unknown. */
  #came(r: Reader, id: AutomationId & { key: string }): Occurrence | null {
    const [o] = occurrencesWhere(r, 'bot = ? AND automation = ? AND trigger_key = ?', [
      id.bot,
      id.slug,
      id.key,
    ]);
    if (o === undefined || ['skipped', 'gated_out', 'coalesced'].includes(o.state)) return null;
    return o.state === 'due' && o.startedAt === undefined ? null : o;
  }
  /** Whether what came was answered, so that nothing has to say it any more. */
  #isAnswered(r: Reader, o: Occurrence): boolean {
    const cards = r
      .prepare('SELECT c.state FROM deliveries d JOIN cards c ON c.id = d.card_id WHERE d.occurrence_id = ?')
      .all([o.id]);
    return cards.length > 0 && cards.every((c) => c['state'] !== 'open');
  }

  /**
   * This device was given a list. Until it says what it holds, each firing of that may ring there: it can have set them all and
   * then have lost its link or its life.
   */
  given(t: Tx, deviceId: string, seq: number, firings: readonly UpcomingFiring[]): void {
    const now = this.#p.clock.now();
    const before = Object.entries(this.#given(t, deviceId)?.firings ?? {}).filter(([, at]) => at > now);
    const all = [...before, ...firings.map((f) => [f.firingId, f.at] as const)];
    writeMeta(t, `list_given:${deviceId}`, { seq, firings: Object.fromEntries(all) }, now);
  }
  readonly #given = (r: Reader, deviceId: string): Given | null =>
    readMeta<Given | null>(r, `list_given:${deviceId}`, null);

  /**
   * All that a device holds now, in the place of what it held. `shown`: what it has rung by itself and still shows. Returns
   * those of both that are wrong, as something can have changed since the device read the list. Null: it was made from an
   * older list than the last word of this device, so it came late, and nothing of it counts.
   */
  keep(
    t: Tx,
    deviceId: string,
    { seq, held, shown = [] }: Pick<HeldRequest, 'seq' | 'held' | 'shown'>,
  ): string[] | null {
    const now = this.#p.clock.now();
    if (seq !== undefined) {
      const newest = Number(t.prepare('SELECT ifnull(max(seq), 0) AS n FROM events').get()?.['n']);
      // A list of a daemon that has since come back from an older copy is newer than anything here.
      if (seq > newest || seq < readMeta<number>(t, `held_seq:${deviceId}`, 0)) return null;
      writeMeta(t, `held_seq:${deviceId}`, seq, now);
    }
    const given = this.#given(t, deviceId);
    // It can have read a newer list since, of which it has not spoken yet.
    if (given !== null && given.seq <= (seq ?? given.seq))
      writeMeta(t, `list_given:${deviceId}`, { seq: given.seq, firings: {} }, now);
    const known = [...held.map((h) => h.firingId), ...shown].flatMap((id) => reminderOf(id) ?? []);
    const stands =
      known.length === 0 ? null : this.#stands(t, deviceId, known, { from: now - DAY_MS, to: now + MOST_MS });
    const cameTo = (firingId: string): Occurrence | null => {
      const id = reminderOf(firingId);
      return id === null ? null : this.#came(t, id);
    };
    t.prepare('DELETE FROM held_firings WHERE device_id = ?').run([deviceId]);
    const add = t.prepare(
      `INSERT OR REPLACE INTO held_firings (device_id, firing_id, rev, created_at, due_at, is_backup)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    const gone: string[] = [];
    for (const { firingId, rev, backup = false } of held) {
      const there = stands?.get(firingId);
      const at = there?.rev === rev ? there.at + (backup ? BACKUP_MS : 0) : null;
      if (at === null && cameTo(firingId) === null) gone.push(firingId);
      else add.run([deviceId, firingId, rev, now, at, Number(backup)]);
    }
    for (const firingId of shown) {
      const came = cameTo(firingId);
      const isRight = came === null ? stands?.has(firingId) === true : !this.#isAnswered(t, came);
      if (!isRight) gone.push(firingId);
    }
    this.#rang(t, deviceId, shown);
    return [...new Set(gone)];
  }
}
