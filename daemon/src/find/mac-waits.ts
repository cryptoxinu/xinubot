import type { FilesCard, LookedPlace } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { ownerZone } from '../engine/zone.ts';
import { XinuError } from '../errors.ts';
import { Visibility } from '../gateway/private.ts';
import type { Host } from '../host.ts';
import { MAC_FOLDERS, choice, eligibleMac, macId, macKey } from '../policy/mac-folders.ts';
import { onPolicyChange, onPolicyConfirm } from '../policy/registries.ts';
import { dropSettings, settingKeysOf } from '../policy/setting-rows.ts';
import { signedItem } from '../policy/signed-items.ts';
import { type Tx, openOf } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { candidatesOf, cardOf, inWords, isAwaited, lookedOf } from './card.ts';
import type { Finder } from './finder.ts';
import { furtherOnline, onFurtherChange } from './further.ts';
import { selectionIn } from './mac.ts';
import type { Candidates, Picks, Search } from './picks.ts';
import type { Asker, FindQuery, Looked } from './types.ts';

const WEEK = 7 * 24 * 60 * 60_000;
const MAX_WAITING = 5;
type Later = NonNullable<Candidates['later']>;

/** Stored with the search, so purging it also removes the query, without another copy. */
function pending(r: Reader, id?: string): string[] {
  return r
    .prepare(
      `SELECT DISTINCT p.id FROM find_picks p, json_each(p.candidates,'$.later.devices') d
    WHERE (?1 IS NULL OR d.value ->> 'id' = ?1) ORDER BY p.id`,
    )
    .all([id ?? null])
    .map((row) => String(row['id']));
}

function keep(t: Tx, s: Search, devices: Later['devices']): void {
  const { later, ...rest } = s.candidates;
  const candidates = devices.length === 0 ? rest : { ...rest, later: { ...later, devices } };
  t.prepare('UPDATE find_picks SET candidates = ? WHERE id = ?').run([JSON.stringify(candidates), s.id]);
}

function available(t: Tx, space: string, now: number): boolean {
  const row = t
    .prepare(
      `SELECT count(*) AS n FROM find_picks p WHERE space=? AND candidates ->> '$.later.until'>?
      AND EXISTS (SELECT 1 FROM json_each(p.candidates,'$.later.devices') WHERE value ->> 'waiting' = 1)
      AND picked IS NULL AND is_no=0`,
    )
    .get([space, now]);
  return Number(row?.['n']) < MAX_WAITING;
}

/** Remove just this Mac, retaining versions from all other sources. */
function withoutMac(c: Candidates, id: string): Candidates {
  const keys = c.keys.filter((k) => k.source !== 'mac:' + id);
  const kept = new Set(keys.map((k) => k.id));
  const shown = c.shown.flatMap((f) => {
    const versions = f.versions.filter((v) => kept.has(v.id));
    if (kept.has(f.id)) return [{ ...f, versions }];
    const [first, ...rest] = versions;
    return first ? [{ ...f, ...first, versions: rest }] : [];
  });
  return { ...c, keys, shown };
}

/** A named engine wait ends only when its card does. No device answered on behalf of the owner. */
function show(t: Tx, s: Search, body: FilesCard): void {
  if (!s.cardId) return;
  const patch = { body, labels: s.labels, fallback: inWords(body, ownerZone(t)) };
  if (s.goal.kind !== 'chat' && !isAwaited(s.goal, s.candidates))
    t.updateCard(s.cardId, { ...patch, state: 'resolved', resolvedBy: null });
  else t.updateCard(s.cardId, patch);
}

function end(t: Tx, s: Search, id?: string): void {
  const later = s.candidates.later;
  if (!later) return;
  const devices = later.devices.filter((d) => id !== undefined && d.id !== id);
  const left = id && !s.picked ? withoutMac(s.candidates, id) : s.candidates;
  keep(t, { ...s, candidates: left }, devices);
  if (
    !s.cardId ||
    s.picked ||
    (left.keys.length === s.candidates.keys.length &&
      !later.devices.some((d) => d.waiting && (!id || d.id === id)))
  )
    return;
  const row = t.prepare("SELECT body FROM cards WHERE id=? AND state='open'").get([s.cardId]);
  if (!row) return;
  const card = JSON.parse(String(row['body'])) as FilesCard;
  const looked = card.looked.map((p) => {
    if (!p.mac || (id ? p.mac !== id : !later.devices.some((d) => d.id === p.mac && d.waiting))) return p;
    return { label: p.label, found: 0, state: id ? ('no_permission' as const) : ('offline' as const) };
  });
  const problem = id
    ? 'Folder access changed on this Mac. I stopped waiting for it.'
    : 'A week has passed. Ask me again to start a new search.';
  const next = { ...s, candidates: { ...left, later: { ...later, devices } } };
  show(t, next, cardOf(next, { looked, problem, draft: card.draft }));
}

const away = (state: string): boolean => state === 'offline' || state === 'timed_out';

export class MacWaits {
  readonly #h: Host;
  readonly #picks: Picks;
  readonly #finder: Finder;
  readonly #stop = new AbortController();
  readonly #asking = new Set<string>();
  readonly #reconnected = new Set<string>();
  #timer: { cancel(): void } | undefined;

  constructor(h: Host, picks: Picks, finder: Finder) {
    this.#h = h;
    this.#picks = picks;
    this.#finder = finder;
  }

  wire(): void {
    onFurtherChange(this.#h, (id) => this.back(id));
    this.#h.extend('macFileLine', (line) => line.onBack((id) => this.back(id)));
    this.#h.extend('devices', (d) =>
      d.onRevoked((t, id, { approvalOnly }) => {
        if (approvalOnly) return;
        dropSettings(t, settingKeysOf(t, macKey(id)));
        this.#forget(t, id);
      }),
    );
    onPolicyChange(
      'thing_setting',
      {
        check: (t, { key, value }) => {
          const id = macId(key);
          if (
            !id ||
            (value !== null &&
              (!choice(value) || !t.prepare(`SELECT 1 FROM devices WHERE id=? AND ${eligibleMac}`).get([id])))
          )
            throw new XinuError('invalid_argument', 'Choose folders on your paired Mac.');
        },
      },
      MAC_FOLDERS,
    );
    onPolicyConfirm('thing_setting', MAC_FOLDERS, (t, item) => {
      const id = macId((item as { key: string }).key);
      if (id) this.#forget(t, id);
    });
  }

  #forget(t: Tx, id: string): void {
    for (const key of pending(t, id)) {
      const row = this.#picks.byId(t, key);
      if (row) end(t, row, id);
    }
  }

  /** One deadline for the earliest retained query. No periodic work on an idle host. */
  schedule(): void {
    if (this.#timer || this.#stop.signal.aborted) return;
    const h = this.#h;
    const now = h.clock.now();
    const due = h.store.readTx(
      (r) => r.prepare("SELECT MIN(candidates ->> '$.later.until') AS due FROM find_picks").get()?.['due'],
    );
    if (typeof due !== 'number') return;
    this.#timer = h.clock.setTimer(Math.max(0, due - now), () => {
      this.#timer = undefined;
      if (this.#stop.signal.aborted) return;
      h.store.tx((t) => {
        for (const key of pending(t)) {
          const row = this.#picks.byId(t, key);
          if (row?.candidates.later && row.candidates.later.until <= h.clock.now()) end(t, row);
        }
      });
      this.schedule();
    });
  }

  /** One invitation per week, only if no place found a good match. */
  prepare(
    t: Tx,
    a: Asker,
    query: FindQuery,
    places: Looked[],
    shown: Candidates,
    looked: LookedPlace[],
  ): Candidates {
    const now = this.#h.clock.now();
    const empty = shown.shown.length === 0;
    if (empty && this.#h.optional('macFileLine') !== null) {
      for (const row of t
        .prepare(
          `SELECT id,name FROM devices WHERE ${eligibleMac} AND
        (file_offer_at IS NULL OR (file_offer_at >= 0 AND file_offer_at <= ?)) ORDER BY id`,
        )
        .all([now - WEEK])) {
        const id = String(row['id']);
        if (
          looked.length >= 100 ||
          !new Visibility(t, id).thread(a.threadId) ||
          choice(signedItem(t, 'thing_setting', macKey(id)))
        )
          continue;
        looked.push({ label: String(row['name']), state: 'not_allowed_yet', found: 0, mac: id });
        t.prepare('UPDATE devices SET file_offer_at=? WHERE id=?').run([now, id]);
      }
    }
    const mayWait = empty && available(t, a.space, now);
    const devices = places.flatMap(({ mac, state }) => {
      if (!mac || (!away(state) && state !== 'searched') || selectionIn(t, mac.id, a) !== mac.selection)
        return [];
      const waiting = mayWait && away(state);
      const place = looked.find((p) => p.mac === mac.id);
      if (place && away(state)) place.waiting = waiting;
      if (waiting) openOf(t).afterCommit.push(() => this.back(mac.id));
      return [{ id: mac.id, selection: mac.selection, waiting }];
    });
    if (devices.length) openOf(t).afterCommit.push(() => this.schedule());
    return devices.length ? { ...shown, later: { query, until: now + WEEK, devices } } : shown;
  }

  tap(t: Tx, s: Search, body: FilesCard, action: string): FilesCard {
    if (action === 'no_mac') {
      for (const p of body.looked)
        if (p.state === 'not_allowed_yet' && p.mac)
          t.prepare('UPDATE devices SET file_offer_at=-1 WHERE id=?').run([p.mac]);
      return { ...body, looked: body.looked.filter((p) => p.state !== 'not_allowed_yet') };
    }
    const later = s.candidates.later;
    const now = this.#h.clock.now();
    if (!later || later.until <= now) throw new XinuError('conflict', 'Ask again to start a new search.');
    if (!available(t, s.space, now))
      return { ...body, problem: 'Five searches are waiting in this space. Try again when one finishes.' };
    const missing = new Set(body.looked.filter((p) => away(p.state)).map((p) => p.mac));
    keep(
      t,
      s,
      later.devices.map((d) => ({ ...d, waiting: d.waiting || missing.has(d.id) })),
    );
    for (const d of later.devices) if (missing.has(d.id)) openOf(t).afterCommit.push(() => this.back(d.id));
    return {
      ...body,
      looked: body.looked.map((p) => (p.mac && away(p.state) ? { ...p, waiting: true } : p)),
    };
  }

  /** A new result needs another tap, even when its name is unchanged. */
  retry(t: Tx, s: Search, next: Candidates, why: string): Candidates {
    const id = s.picked?.source;
    const later = s.candidates.later;
    const device = later?.devices.find((d) => 'mac:' + d.id === id);
    if (
      !device ||
      !later ||
      later.until <= this.#h.clock.now() ||
      !['changed', 'gone', 'unreachable'].includes(why) ||
      selectionIn(t, device.id, s) !== device.selection
    )
      return next;
    if (why === 'unreachable' && !available(t, s.space, this.#h.clock.now())) return next;
    const devices = later.devices.map((d) =>
      d === device ? { ...d, waiting: true, changed: why === 'changed' } : d,
    );
    openOf(t).afterCommit.push(() => this.back(device.id));
    return { ...withoutMac(next, device.id), later: { ...later, devices } };
  }

  back(id: string, only?: string): void {
    const h = this.#h;
    if (
      this.#stop.signal.aborted ||
      (!h.optional('presence')?.connected(id) &&
        !h.optional('macFileLine')?.listening(id) &&
        !furtherOnline(h, id))
    )
      return;
    for (const key of only ? [only] : h.store.readTx((r) => pending(r, id))) {
      const tag = key + id;
      if (this.#asking.has(tag)) {
        this.#reconnected.add(tag);
        continue;
      }
      this.#asking.add(tag);
      void this.#resume(key, id)
        .catch((e: unknown) => {
          if (!this.#stop.signal.aborted) h.log.error('find.resume', e);
        })
        .finally(() => {
          this.#asking.delete(tag);
          if (this.#reconnected.delete(tag)) this.back(id, key);
        });
    }
  }

  async #resume(key: string, id: string): Promise<void> {
    const h = this.#h;
    const s = h.store.readTx((r) => this.#picks.byId(r, key));
    const later = s?.candidates.later;
    const d = later?.devices.find((x) => x.id === id);
    if (!s || !d?.waiting || !later || s.picked || s.isNo || !s.cardId) return;
    if (later.until <= h.clock.now()) {
      h.store.tx((t) => end(t, s));
      return;
    }
    if (!h.store.readTx((r) => r.prepare("SELECT 1 FROM cards WHERE id=? AND state='open'").get([s.cardId])))
      return;
    const { bot, askedBy } = h.port('spaceContext').of(s.runId);
    const a: Asker = { ...s, bot, askedBy };
    if (h.store.readTx((r) => selectionIn(r, id, a)) !== d.selection) return;
    const found = await this.#finder.find(later.query, a, this.#stop.signal, id);
    const answer = found.looked.find((p) => p.mac?.id === id);
    if (!answer || away(answer.state)) return;
    h.store.tx((t) => {
      const row = this.#picks.byId(t, key);
      if (
        !row?.cardId ||
        row.picked ||
        row.isNo ||
        row.candidates.later?.until !== later.until ||
        later.until <= h.clock.now() ||
        !row.candidates.later?.devices.some((x) => x.id === id && x.waiting && x.selection === d.selection) ||
        selectionIn(t, id, a) !== d.selection
      )
        return;
      const card = t.prepare("SELECT body FROM cards WHERE id=? AND state='open'").get([row.cardId]);
      if (!card) return;
      if (answer.state !== 'searched') return end(t, row, id);
      const before = JSON.parse(String(card['body'])) as FilesCard;
      const fresh = candidatesOf(found, row.searches + 1);
      const devices = row.candidates.later.devices.map((x) => (x.id === id ? { ...x, waiting: false } : x));
      const old = withoutMac(row.candidates, id);
      const shown = [...fresh.shown, ...old.shown].slice(0, 8);
      const ids = new Set(shown.flatMap((f) => [f.id, ...f.versions.map((v) => v.id)]));
      const candidates: Candidates = {
        shown,
        keys: [...fresh.keys, ...old.keys].filter((k) => ids.has(k.id)),
        later: { ...later, devices },
      };
      const labels = found.labels.reduce(unionLabels, row.labels);
      const next = this.#picks.again(t, key, { ...row, candidates, labels, searches: row.searches + 1 });
      const looked = before.looked.map((p) => (p.mac === id ? (lookedOf(found.looked)[0] ?? p) : p));
      const body = cardOf(next, {
        looked,
        draft: before.draft,
        ...(fresh.shown.length
          ? d.changed
            ? { problem: 'The file changed. Choose a file from the new results.' }
            : {}
          : {
              problem:
                'I looked again on your Mac and found no match there. You can give me another name or place.',
            }),
      });
      show(t, next, body);
    });
  }

  stop(): void {
    this.#timer?.cancel();
    this.#stop.abort();
  }
}
