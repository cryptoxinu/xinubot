import { sha256Hex } from '@xinu/proto/signing';
import { configOf } from '../connectors/mail/index.ts';
import { parseHandle } from '../connectors/shared/handles.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Host } from '../host.ts';
import { townAsItLeaves } from '../lookups/leaving.ts';
import { entriesIn } from '../memory/people-handles.ts';
import { DAY_LINK } from './apple.ts';
import type { Signal, Wait } from '../scheduler/reminder-form.ts';
import type { Reminders } from '../scheduler/reminders.ts';
import { type Stored, announce, automationsWhere, findAutomation, audienceOf } from '../scheduler/rows.ts';
import { OwnPlaces } from '../scheduler/triggers/places.ts';
import type { Tx, Store } from '../store/index.ts';
import { segmentsIn } from '../trackers/segments.ts';
import { momentOf } from '../trackers/values.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** No fuzzy matching. An exact name with several people or mail addresses is still ambiguous. */
export function sentLink(r: Reader, space: string, text: string): Signal | undefined {
  const match = /^(?:call|write(?: to)?|send(?: .+? to)?|answer)\s+(.+?)[.!]?$/i.exec(text.trim())?.[1];
  if (!match) return;
  const raw = parseHandle('email', match);
  if (raw) return { message_to: raw.value };
  const rows = r
    .prepare(
      "SELECT name, handles FROM entities WHERE space=? AND kind='person' AND merged_into IS NULL AND origin='owner'",
    )
    .all([space]);
  const named = rows.filter((x) => {
    const name = String(x['name']).toLowerCase();
    const person = match.toLowerCase();
    return name === person || person.startsWith(name + ' about ') || person.startsWith(name + ' regarding ');
  });
  const [one] = named;
  if (!one || named.length !== 1) return;
  const emails = entriesIn(one['handles']).filter((e) => e.kind === 'email');
  const email = emails[0];
  if (email && emails.length === 1 && parseHandle('email', email.value)) return { message_to: email.value };
}

export function canWatch(h: Host, r: Reader, space: string, c: Wait): boolean {
  if ('place' in c)
    return (
      DAY_LINK.regions &&
      !!r.prepare("SELECT 1 FROM devices WHERE kind='phone' AND state='enrolled' AND is_owners=1").get([])
    );
  if ('weather' in c) return h.optional('forecast')?.isOn() === true;
  if ('message_from' in c || 'message_to' in c)
    return (
      h
        .optional('mail')
        ?.connector.accounts(space)
        .some(
          (a) => a.state === 'ok' && !a.paused && ('message_to' in c || configOf(a).backend !== 'imap'),
        ) === true
    );
  return true;
}
const address = (c: Wait) =>
  'message_from' in c ? c.message_from : 'message_to' in c ? c.message_to : undefined;
export function checkSignal(r: Reader, space: string, c: Wait): void {
  const bad = (message: string): never => {
    throw new XinuError('invalid_argument', message, { field: 'condition' });
  };
  const handle = address(c);
  if (handle !== undefined && !parseHandle('email', handle)) bad('Which email address should I watch?');
  if (
    'find_closed' in c &&
    !r.prepare('SELECT 1 FROM finds WHERE id=? AND space=?').get([c.find_closed, space])
  )
    bad('Which item in Today?');
  if ('account' in c && !r.prepare('SELECT 1 FROM accounts WHERE id=? AND space=?').get([c.account, space]))
    bad('Which calendar in this space?');
  if ('segment' in c && !segmentsIn(r, space).some((x) => x.id === c.segment)) bad('Which journey?');
  if (
    'file' in c &&
    (c.file.name.includes(String.fromCharCode(0)) ||
      /[/\\]/.test(c.file.name) ||
      c.file.name.startsWith('.') ||
      !r.prepare('SELECT 1 FROM folders WHERE id=? AND space=?').get([c.file.folderId, space]))
  )
    bad('Choose a file in an opened folder.');
  if ('weather' in c && c.weather.from >= c.weather.to) bad('When should I check the forecast?');
}
/** A version owns its observation. No text, place or address is stored with it. */
const mark = (s: Stored, c: Wait) => 'reminder-check:' + sha256Hex(JSON.stringify([s.ownId, s.version, c]));
// Only the live daemon can vouch for a recent check. A backup or a restart carries no evidence.
const readings = new WeakMap<Store, Map<string, { at: number; value: boolean }>>();
function record(store: Store, s: Stored, c: Signal, value: boolean | null, now: number): void {
  const cache = readings.get(store) ?? new Map<string, { at: number; value: boolean }>();
  readings.set(store, cache);
  if (cache.size > 4096) for (const [key, x] of cache) if (x.at < now - 2 * MINUTE) cache.delete(key);
  if (value === null) cache.delete(mark(s, c));
  else cache.set(mark(s, c), { at: now, value });
}
export function knownSignal(r: Reader, s: Stored, c: Signal, store: Store, now: number): boolean | null {
  if ('find_closed' in c) {
    const f = r.prepare('SELECT state FROM finds WHERE id=? AND space=?').get([c.find_closed, s.space]);
    return f ? f['state'] === 'closed' : null;
  }
  const got = readings.get(store)?.get(mark(s, c));
  return got && now >= got.at && now - got.at <= 90_000 ? got.value : null;
}
function markWeather(t: Tx, s: Stored, c: Wait, at: number): void {
  t.prepare('INSERT OR REPLACE INTO meta(key,value,created_at) VALUES(?,?,?)').run([mark(s, c), 'no', at]);
}

/** An owner-ordered check is independent of the switch for unsolicited finds. */
export class Signals {
  readonly #h: Host;
  readonly #r: Reminders;
  readonly #files: OwnPlaces;
  constructor(h: Host, r: Reminders, root: string) {
    this.#h = h;
    this.#r = r;
    this.#files = new OwnPlaces({
      dataRoot: root,
      folders: () => h.optional('folders'),
      host: () => h.optional('fileParts')?.host?.() ?? h.port('helper'),
    });
  }
  async look(): Promise<void> {
    const h = this.#h;
    const checks = h.store.readTx((r) =>
      automationsWhere(r, "enabled=1 AND holds='[]' AND substr(slug,1,2)='r-'").flatMap((s) => {
        const params = this.#r.watch(r, s);
        if (!params || audienceOf(r, s) === 'nobody') return [];
        return (['doneWhen', 'unless', 'wait'] as const).flatMap((field) => {
          const c = params[field];
          return c && !('row' in c) ? [{ s, field, c }] : [];
        });
      }),
    );
    for (const { s, field, c } of checks) {
      try {
        const value = await this.#read(s, c).catch((e: unknown) => {
          h.log.error('reminders.source', e, { slug: s.slug });
          return null;
        });
        h.store.tx((t) => {
          const current = findAutomation(t, s);
          if (
            !current?.enabled ||
            current.holds.length ||
            current.ownId !== s.ownId ||
            current.version !== s.version
          )
            return;
          if (field === 'wait') {
            if (value === true && current.nextDueAt !== null && current.nextDueAt > h.clock.now())
              this.#r.reached(t, current);
            return;
          }
          const before = this.#r.isTrue(t, current, c as Signal);
          record(h.store, current, c as Signal, value, h.clock.now());
          if (field === 'doneWhen' && value) this.#r.seenDone(t, current);
          else if (before !== value) announce(t, current);
        });
      } catch (e) {
        h.log.error('reminders.check', e, { slug: s.slug });
      }
    }
  }
  async #read(s: Stored, c: Wait): Promise<boolean | null> {
    const h = this.#h,
      now = h.clock.now();
    if ('find_closed' in c) return h.store.readTx((r) => knownSignal(r, s, c, h.store, now));
    if ('file' in c) {
      await this.#files.refresh();
      const found = await this.#files.look(s.space, { folderId: c.file.folderId, relPath: c.file.name });
      return !found.isFolder && Object.hasOwn(found.entries, c.file.name);
    }
    if ('segment' in c) {
      const segment = h.store.readTx((r) => segmentsIn(r, s.space).find((x) => x.id === c.segment));
      const at = segment?.[c.side];
      if (!at || segment?.status === 'cancelled') return false;
      return now >= momentOf(at) - c.beforeMinutes * MINUTE && s.createdAt <= momentOf(at);
    }
    if ('event' in c) {
      const calendar = h.optional('calendar')?.connector;
      const account = calendar
        ?.accounts(s.space)
        .find((a) => a.id === c.account && a.state === 'ok' && !a.paused);
      if (!account || !calendar) return null;
      try {
        const { event } = await calendar.get(account, c.event);
        if (event.status === 'cancelled' || event.myResponse === 'declined') return false;
        if ('state' in c) return c.state === 'exists' || event.endUtc <= now;
        return s.createdAt <= event.startUtc && now >= event.startUtc - c.beforeMinutes * MINUTE;
      } catch (e) {
        if (e instanceof XinuError && e.code === 'not_found') return false;
        throw e;
      }
    }
    if ('weather' in c) {
      const weather = h.optional('forecast');
      const w = c.weather;
      if (!weather?.isOn() || now >= w.to || now < w.from - 24 * HOUR) return null;
      const last = h.store.readTx((r) =>
        r.prepare('SELECT created_at FROM meta WHERE key=?').get([mark(s, c)]),
      );
      if (Number(last?.['created_at'] ?? 0) > now - 3 * HOUR) return null;
      h.store.tx((t) => markWeather(t, s, c, now));
      const audience = h.store.readTx((r) => audienceOf(r, s));
      if (audience === 'nobody') return null;
      const controller = new AbortController();
      const timer = h.clock.setTimer(15_000, () => controller.abort());
      try {
        const asker = { space: s.space, audience, signal: controller.signal };
        const town = townAsItLeaves(h.port('redactor'), s.originThread ?? s.threadId ?? '', w.place);
        const [where, ...others] = await weather.towns(town, asker);
        if (!where || others.some((x) => x.name === where.name && x.within === where.within)) return null;
        const forecast = await weather.at(where, { ...asker, maxAgeMs: 3 * HOUR });
        if (forecast.readAt < now - 6 * HOUR) return null;
        return forecast.hours.some((hour) => {
          const at = Temporal.PlainDateTime.from(hour.at).toZonedDateTime(forecast.zone).epochMilliseconds;
          return (
            at >= w.from &&
            at < w.to &&
            at + HOUR > now &&
            (w.what === 'rain' ? hour.rain > 0 : hour.temperature !== null && hour.temperature <= 0)
          );
        });
      } finally {
        timer.cancel();
      }
    }
    if ('place' in c) return null; // The phone watches the boundary itself.
    const mail = h.optional('mail')?.connector;
    if (!mail) return null;
    const sent = 'message_to' in c;
    const handle = parseHandle('email', sent ? c.message_to : c.message_from)?.value;
    if (!handle) return null;
    let read = false;
    let failed = false;
    for (const a of mail.accounts(s.space).filter((a) => a.state === 'ok' && !a.paused)) {
      if (!sent && configOf(a).backend === 'imap') continue;
      const heads = await mail
        .at(a, async (b, k) =>
          sent ? b.sentTo(k, handle, s.createdAt, 5) : [await b.newestFrom(k, handle, s.createdAt)],
        )
        .catch((e: unknown) => {
          failed = true;
          h.log.error('reminders.mail', e, { account: a.id });
          return null;
        });
      if (!heads) continue;
      read = true;
      if (
        heads.some(
          (x) =>
            x &&
            x.date > s.createdAt &&
            x.date <= now &&
            !x.draft &&
            !x.away &&
            !x.automatic &&
            (sent
              ? x.sent && [...x.to, ...x.cc].some((y) => y.handle.value === handle)
              : !x.sent && x.authenticated === 'pass' && x.from?.handle.value === handle),
        )
      )
        return true;
    }
    return read && !failed ? false : null;
  }
}
