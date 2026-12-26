import type { DateRow, HealthComponent, HelperParams, Json, LinkChoice, LinkView } from '@xinu/proto';
import { putNotice } from '../engine/health.ts';
import { XinuError } from '../errors.ts';
import { readMeta, writeMeta } from '../gateway/meta.ts';
import type { Host } from '../host.ts';
import { type SqlDriver, type Tx, openOf } from '../store/index.ts';
import {
  GRACE,
  type Month,
  STEP,
  emptyMonth,
  isSpent,
  limitOf,
  monthOf,
  nextBill,
  spendOf,
} from './month.ts';

export type LinkSeen = HelperParams['daemon.link_seen'];
export type LinkOwn = NonNullable<HelperParams['system.link_admit']['own']>;
type Reader = Pick<SqlDriver, 'prepare'>;

/** What stays over a restart. The months of our relay are here too, for it forgets them itself. */
interface Kept {
  choice: LinkChoice;
  rev: number;
  /** Our relay. */
  url?: string;
  billDay?: number;
  /** The free one on which this Mac was last. */
  free?: string;
  month?: Month;
  /** The month and limit whose end the owner was told of. */
  told?: string;
}
const NONE: Kept = { choice: 'auto', rev: 0 };
/** The database is written again when so many bytes came together. A shown figure may be that much behind. */
const WRITE_AT = 10_000_000;
const NAME = { own: 'Our relay', free: "iroh's free relay" };

/** The address as it is signed and dialled: `https`, a name, and nothing behind it. */
export function relayUrl(text: string): string {
  const url = URL.canParse(text.trim()) ? new URL(text.trim()) : null;
  const isPlain =
    url !== null &&
    [url.protocol, url.username, url.password, url.pathname, url.search, url.hash].join('') === 'https:/';
  if (!isPlain || !url.hostname.includes('.'))
    throw new XinuError(
      'invalid_argument',
      'the address of a relay is https:// and a name, with nothing behind it',
    );
  return url.href;
}

/**
 * The switch between the relays (R-353, R-354) and what ours may cost (R-363). The owner's choice is kept here, and
 * Xinu Host says how it stands with each relay. Nothing here dials.
 */
export class LinkSetting {
  readonly #h: () => Host;
  #on = { free: false, own: false, refused: false, clockOff: false };
  /** Xinu Host has said how it stands since the start. */
  #heard = false;
  /** What the devices were told last, without the figures that move all the time. */
  #shown = '';
  readonly #changed: () => void;

  /** `changed`: what Xinu Host must know of our relay is another. */
  constructor(host: () => Host, changed: () => void) {
    this.#h = host;
    this.#changed = changed;
  }

  view(r: Reader): LinkView {
    const kept = readKept(r);
    const { url, free } = kept;
    const month = this.#month(kept);
    return {
      ...{
        choice: kept.choice,
        rev: kept.rev,
        freeOn: this.#on.free,
        spent: url !== undefined && isSpent(month),
      },
      relays: [
        ...(free === undefined ? [] : [{ kind: 'free' as const, url: free }]),
        ...(url === undefined ? [] : [{ kind: 'own' as const, url }]),
      ],
      ...(url === undefined
        ? {}
        : {
            ownOn: this.#on.own,
            ...(this.#on.refused ? { ownRefused: true } : {}),
            ...(this.#on.clockOff ? { clockOff: true } : {}),
            spend: spendOf(month, this.#h().clock.now()),
          }),
      ...(kept.billDay === undefined ? {} : { billDay: kept.billDay }),
    };
  }

  /** What Xinu Host needs for our relay, with the figures that it gives back to one that was restarted. */
  own(r: Reader): LinkOwn | null {
    const kept = readKept(r);
    if (kept.url === undefined) return null;
    const month = this.#month(kept);
    // Where nothing else may carry them, the devices still need a way on which the owner is asked.
    const grace = kept.choice === 'own' ? GRACE : 0;
    return {
      ...{ url: kept.url, month: month.month, bytes: month.bytes },
      limit: Math.min(limitOf(month) + grace, month.most),
      ...(kept.choice === 'own' ? { only: true } : {}),
    };
  }

  choose(t: Tx, choice: LinkChoice, rev: number): LinkView {
    const kept = this.#at(t, rev);
    if (choice === 'own' && kept.url === undefined)
      throw new XinuError('conflict', 'there is no relay of your own');
    // It counts only when this Mac is there too, or the devices would be sent to a place where nobody is.
    if (choice !== 'auto' && choice !== kept.choice && !this.#on[choice])
      throw new XinuError('conflict', `${NAME[choice]} does not answer. Nothing was changed.`);
    return this.#save(t, { ...kept, choice, rev: kept.rev + 1 });
  }

  more(t: Tx, month: string, rev: number): LinkView {
    const kept = this.#at(t, rev);
    const now = this.#month(kept);
    if (kept.url === undefined || now.month !== month) throw new XinuError('conflict', 'that month is over');
    if (limitOf(now) >= now.most) throw new XinuError('conflict', 'the relay itself ends at this limit');
    // No more than there is, or a tap would also count for a limit that the relay gets later.
    const more = now.more + Math.min(STEP, now.most - limitOf(now));
    return this.#save(t, { ...kept, rev: kept.rev + 1, month: { ...now, more } });
  }

  /** The signed address of a new relay, or none. What was counted at the one before says nothing of this one. */
  relay(t: Tx, next: { url?: string; billDay?: number }): LinkView {
    const { choice, rev, free, month, told, url: before } = readKept(t);
    const url = next.url === undefined ? undefined : relayUrl(next.url);
    const isSame = url !== undefined && url === before;
    // "Our relay only" would leave everybody without a way until the new one has shown that it works. A first one is
    // offered as the one that takes over, so what was chosen before there was a choice does not hold it back.
    const staysFree = choice === 'free' && before !== undefined && url !== undefined;
    if (!isSame) {
      const on = this.#on;
      openOf(t).afterRollback.push(() => {
        this.#on = on;
      });
      this.#on = { ...on, own: false, refused: false, clockOff: false };
    }
    return this.#save(t, {
      ...{ choice: isSame || staysFree ? choice : 'auto', rev: rev + 1 },
      ...(free === undefined ? {} : { free }),
      ...(url === undefined ? {} : { url }),
      ...(url === undefined || next.billDay === undefined ? {} : { billDay: next.billDay }),
      ...(isSame && month !== undefined ? { month } : {}),
      ...(isSame && told !== undefined ? { told } : {}),
    });
  }

  /** How it stands at Xinu Host. The larger figure of a month counts, for a relay that was restarted begins at nothing. */
  seen(s: LinkSeen): LinkView {
    const { store } = this.#h();
    const before = store.readTx((r) => readKept(r));
    // A word that was on its way while the owner entered another address says nothing of that one.
    const isOfOurs = before.url !== undefined && (s.own === undefined || s.own === before.url);
    this.#on = {
      ...{ free: s.freeOn, own: isOfOurs && s.ownOn, refused: isOfOurs && s.ownRefused === true },
      clockOff: isOfOurs && s.clockOff === true,
    };
    this.#heard = true;
    const month = this.#month(before);
    const counted = isOfOurs && s.month?.month === month.month ? s.month : null;
    const next: Month = {
      ...month,
      bytes: Math.max(month.bytes, counted?.bytes ?? 0),
      most: counted?.limit ?? month.most,
    };
    const isNews =
      (before.url !== undefined && before.month !== undefined && before.month.month !== month.month) ||
      (s.free !== undefined && s.free !== before.free) ||
      next.bytes - month.bytes >= WRITE_AT ||
      next.most !== month.most ||
      isSpent(next) !== isSpent(month);
    const now = store.tx((t) => {
      const kept: Kept = { ...before, ...(s.free === undefined ? {} : { free: s.free }) };
      if (isNews) this.#write(t, before.url === undefined ? kept : { ...kept, month: next });
      return this.#tell(t);
    });
    if (isNews) this.#changed();
    return now;
  }

  /** The bill of our relay, for "Dates". */
  dates(): DateRow[] {
    const { url, billDay, choice } = this.#h().store.readTx((r) => readKept(r));
    if (url === undefined || billDay === undefined) return [];
    const at = nextBill(billDay, this.#h().clock.now());
    return [
      {
        ...{ kind: 'relay_bill', name: 'The bill for our relay', at },
        action:
          choice === 'own'
            ? 'Nothing to do while the payment works. Without it your devices connect only where a direct way exists.'
            : "Nothing to do while the payment works. Without it your devices use iroh's free relay.",
      },
    ];
  }

  /** The row of our relay in Health, once Xinu Host has said how it stands. */
  health(): HealthComponent[] {
    const { url, ...kept } = this.#h().store.readTx((r) => readKept(r));
    if (url === undefined || !this.#heard) return [];
    const row = { component: 'relay', title: 'Our relay' };
    if (this.#on.refused)
      return [
        {
          ...row,
          state: 'failed',
          detail: this.#on.clockOff
            ? 'It refuses this Mac, because the clock of this Mac is wrong. Set the time to automatic in System Settings.'
            : 'It does not know this Mac: its setting HOST_KEYS names another.',
        },
      ];
    if (isSpent(this.#month(kept)))
      return [{ ...row, state: 'off', detail: 'It has used its share for this month.' }];
    if (this.#on.own) return [{ ...row, state: 'ok' }];
    const rest =
      kept.choice === 'own'
        ? 'Without a direct way your devices are not connected.'
        : 'Your devices use the other ways.';
    return [{ ...row, state: 'off', detail: `It does not answer. ${rest}` }];
  }

  /** The kept month while it runs, else a new one with what the relay said of its own limit. */
  #month(kept: Kept): Month {
    const now = this.#h().clock.now();
    return kept.month?.month === monthOf(now) ? kept.month : emptyMonth(now, kept.month?.most);
  }

  #at(t: Tx, rev: number): Kept {
    const kept = readKept(t);
    if (kept.rev !== rev) throw new XinuError('conflict', 'the connection was changed meanwhile');
    return kept;
  }

  #save(t: Tx, kept: Kept): LinkView {
    this.#write(t, kept);
    return this.#tell(t);
  }

  #write(t: Tx, kept: Kept): void {
    const month = kept.month;
    const end = month !== undefined && isSpent(month) ? `${month.month} ${limitOf(month)}` : undefined;
    const isNew = end !== undefined && end !== kept.told;
    if (isNew) putNotice(t, { code: 'relay_spent', text: spentWords(kept, month as Month) });
    writeMeta(
      t,
      'link',
      { ...kept, ...(isNew ? { told: end } : {}) } as unknown as Json,
      this.#h().clock.now(),
    );
  }

  /** The other devices hear of it, unless only the figures moved. */
  #tell(t: Tx): LinkView {
    const link = this.view(t);
    const { spend, ...rest } = link;
    const shown = JSON.stringify([rest, spend?.month, spend?.limit, spend?.most]);
    if (shown === this.#shown) return link;
    t.append({ type: 'link.changed', payload: { link } });
    // Rolled back, nobody was told.
    openOf(t).afterCommit.push(() => {
      this.#shown = shown;
    });
    return link;
  }
}

function spentWords({ choice }: Kept, m: Month): string {
  const used = `Our relay has passed on its ${Math.round(limitOf(m) / 1e9)} GB for this month.`;
  if (choice !== 'own')
    return `${used} Until the month ends your devices use iroh's free relay when no direct way exists.`;
  const more = limitOf(m) < m.most ? ', or allow more for this month' : '';
  return `${used} Open Connection to use iroh's free relay${more}.`;
}

/**
 * After a restore this Mac has another link key, which our relay refuses until its setting names it. Alone it would
 * leave every device without a way, also to be paired again. The address stays.
 */
export function afterRestore(t: Tx, now: number): void {
  const kept = readKept(t);
  if (kept.choice !== 'own') return;
  writeMeta(t, 'link', { ...kept, choice: 'auto', rev: kept.rev + 1 } as unknown as Json, now);
}

const readKept = (r: Reader): Kept => readMeta(r, 'link', NONE as unknown as Json) as unknown as Kept;
