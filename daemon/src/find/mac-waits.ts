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
import { candidatesOf, cardOf, inWords, lookedOf } from './card.ts';
import type { Finder } from './finder.ts';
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

export class MacWaits {
  readonly #h: Host;
  readonly #picks: Picks;
  readonly #finder: Finder;
  readonly #stop = new AbortController();
  readonly #asking = new Set<string>();

  constructor(h: Host, picks: Picks, finder: Finder) {
    this.#h = h;
    this.#picks = picks;
    this.#finder = finder;
  }

  wire(): void {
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
      if (row?.candidates.later)
        keep(
          t,
          row,
          row.candidates.later.devices.filter((d) => d.id !== id),
        );
    }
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
    if (empty) {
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
    const waiting = empty && available(t, a.space, now);
    const devices = places.flatMap(({ mac, state }) => {
      if (!mac || state !== 'offline' || selectionIn(t, mac.id, a) !== mac.selection) return [];
      const place = looked.find((p) => p.mac === mac.id);
      if (place) place.waiting = waiting;
      if (waiting) openOf(t).afterCommit.push(() => this.back(mac.id));
      return [{ id: mac.id, selection: mac.selection, waiting }];
    });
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
    keep(
      t,
      s,
      later.devices.map((d) => ({ ...d, waiting: true })),
    );
    for (const d of later.devices) openOf(t).afterCommit.push(() => this.back(d.id));
    return {
      ...body,
      looked: body.looked.map((p) => (p.mac && p.state === 'offline' ? { ...p, waiting: true } : p)),
    };
  }

  back(id: string): void {
    const h = this.#h;
    if (
      this.#stop.signal.aborted ||
      (!h.optional('presence')?.connected(id) && !h.optional('macFileLine')?.listening(id))
    )
      return;
    for (const key of h.store.readTx((r) => pending(r, id))) {
      const tag = key + id;
      if (this.#asking.has(tag)) continue;
      this.#asking.add(tag);
      void this.#resume(key, id)
        .catch((e: unknown) => {
          if (!this.#stop.signal.aborted) h.log.error('find.resume', e);
        })
        .finally(() => this.#asking.delete(tag));
    }
  }

  async #resume(key: string, id: string): Promise<void> {
    const h = this.#h;
    const s = h.store.readTx((r) => this.#picks.byId(r, key));
    const later = s?.candidates.later;
    const d = later?.devices.find((x) => x.id === id);
    if (!s || !d?.waiting || !later || s.picked || s.isNo) return;
    if (later.until <= h.clock.now()) {
      h.store.tx((t) => keep(t, s, []));
      return;
    }
    const a: Asker = { ...s, bot: '', askedBy: null };
    if (h.store.readTx((r) => selectionIn(r, id, a)) !== d.selection) return;
    const found = await this.#finder.find(later.query, a, this.#stop.signal, id);
    if (!found.looked.some((p) => p.mac?.id === id && p.state === 'searched')) return;
    h.store.tx((t) => {
      const row = this.#picks.byId(t, key);
      if (
        !row?.cardId ||
        row.picked ||
        row.isNo ||
        row.searches !== s.searches ||
        later.until <= h.clock.now() ||
        !row.candidates.later?.devices.some((x) => x.id === id && x.waiting && x.selection === d.selection) ||
        selectionIn(t, id, a) !== d.selection
      )
        return;
      const card = t.prepare("SELECT body FROM cards WHERE id=? AND state='open'").get([row.cardId]);
      if (!card) return;
      const before = JSON.parse(String(card['body'])) as FilesCard;
      const fresh = candidatesOf(found, row.searches + 1);
      const devices = row.candidates.later.devices.filter((x) => x.id !== id);
      const candidates: Candidates = {
        shown: [...fresh.shown, ...row.candidates.shown].slice(0, 8),
        keys: [...fresh.keys, ...row.candidates.keys],
        ...(devices.length ? { later: { ...later, devices } } : {}),
      };
      const labels = found.labels.reduce(unionLabels, row.labels);
      const next = this.#picks.again(t, key, { ...row, candidates, labels, searches: row.searches + 1 });
      const looked = before.looked.map((p) => (p.mac === id ? (lookedOf(found.looked)[0] ?? p) : p));
      const body = cardOf(next, {
        looked,
        draft: before.draft,
        ...(fresh.shown.length
          ? {}
          : { problem: 'I looked when your Mac came back online and found no match there.' }),
      });
      t.updateCard(row.cardId, { body, fallback: inWords(body, ownerZone(t)) });
    });
  }

  stop(): void {
    this.#stop.abort();
  }
}
