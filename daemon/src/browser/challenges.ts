import type { Json, Labels } from '@xinu/proto';
import { noticeThread } from '../engine/health.ts';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import { type Store, type Tx, openOf } from '../store/index.ts';
import type { Seen, Site } from './sites.ts';
import { type OpenTab, computerOf } from './tabs.ts';
import type { ChallengeEnd } from './types.ts';

/** Rule 11: so long a tab waits for the owner. */
export const WAIT_MS = 24 * 3_600_000;
/** After so many on one site a run does not open it again (rule 31). */
const MOST_OF_A_SITE = 3;
/** How often it is looked whether the owner has solved it, in the view or in the window at the Mac. */
const LOOK_MS = 4000;

type Kind = 'challenge' | 'sign_in';
/** Who wants to know whether it is over: the owner, who says that it is done, a run that asks once more, or the clock. */
export type Asker = 'owner' | 'run' | null;
/** How a card ended, and by whom. Only the word of the owner says who somebody is where the site does not (L18, rule h). */
export interface CardEnd {
  tab: string;
  end: ChallengeEnd;
  by: 'owner' | 'run' | 'code' | 'clock' | 'page';
  /** Who was seen to be signed in. Nothing of it is noted yet. */
  seen: Seen | null;
}
/** A login that code of the vault has typed on this page, and whether the word of the owner can still only be about it. */
export interface TypedLogin {
  attempt: string;
  isUntouched(): Promise<boolean>;
}
interface Waiting {
  kind: Kind;
  tab: OpenTab;
  cardId: string;
  until: number;
  /** Set while a look is under way, so that two never run beside each other. */
  busy: { asked: Asker } | null;
  /** The owner said "Done" meanwhile: it is looked at once more for them. */
  again: boolean;
  /** The owner said with "Done" that it is the person who was signed in there before. */
  same: boolean;
  /** Null: code has typed nothing here, or the page still asked for a login when the owner got it. */
  typed: TypedLogin | null;
  /** Of a question that is no check of the site: when it is over. */
  isOver: (() => Promise<boolean>) | null;
  timer: { cancel(): void } | null;
  end: PromiseWithResolvers<ChallengeEnd>;
}
export interface ChallengesParts {
  clock: Clock;
  store(): Store;
  pin(id: string, until: number, why: Kind): void;
  unpin(id: string): void;
  /** It is solved, and stays pinned until its run has used the tab. */
  keep(id: string): void;
  /** Whether it is over: the check is gone, or the right person is signed in. */
  isOver(tab: OpenTab, kind: Kind, asked: Asker): Promise<boolean | Seen>;
  /** Notes a sign-in by hand, in the transaction of its card. False: the account is another one since. */
  claim(t: Tx, seen: Seen): boolean;
}

/** What a page asks of the owner that is no check for a person: their bank wants to hear from them. */
export interface AskMore {
  cardId?: string;
  until?: number;
  /** Shown to the owner. */
  reason?: string;
  isOver?: () => Promise<boolean>;
}
/** Shown to the owner. */
const CHECK = 'The site wants to know that you are a person';

const siteOf = (o: OpenTab): string => URL.parse(o.page?.url ?? o.address)?.host ?? '';
const NONE: Labels = { spaces: [], private: false, untrusted: false, privateSources: [] };

/**
 * What only the owner can do on a page: pass a check for a person, or sign in (rules 29 to 32). Each is one card. The
 * bot sends nothing to the page while it waits.
 */
export class Challenges {
  readonly #p: ChallengesParts;
  readonly #open = new Map<string, Waiting>();
  /** How a card of this process ended, by its id. */
  readonly #ends = new Map<string, ChallengeEnd>();
  readonly #met = new Map<string, number>();
  #decide: (t: Tx, e: CardEnd) => boolean | null = () => null;

  constructor(p: ChallengesParts) {
    this.#p = p;
  }

  /**
   * Hears of every end in the transaction that settles the card, and decides it where a sign-in by code hangs on the card.
   * False: that one did not work, so the card is not solved either. Null: no such sign-in has a say.
   */
  onEnd(fn: (t: Tx, e: CardEnd) => boolean | null): void {
    this.#decide = fn;
  }
  isWaiting(tab: string): boolean {
    return this.#open.has(tab);
  }

  /** Whether this run has met so many checks on this site that it opens it no more. */
  isTooMany(runId: string | null, host: string): boolean {
    return (this.#met.get(`${runId ?? ''} ${host}`) ?? 0) >= MOST_OF_A_SITE;
  }

  /** The card for a check, or the one that is there already. A card that another lane made is given by its id. */
  ask(tab: OpenTab, o: AskMore = {}): Waiting {
    return this.#raise(tab, 'challenge', o, (t, until) =>
      this.#card(t, tab, 'challenge', {
        ...{ leaseId: tab.id, site: siteOf(tab), reason: o.reason ?? CHECK, pinnedUntil: until },
      }),
    );
  }
  signIn(
    tab: OpenTab,
    { account, label, origin, asksSame }: Pick<Site, 'account' | 'label' | 'origin' | 'asksSame'>,
    typed: TypedLogin | null = null,
  ): Waiting {
    // A page that was opened in Connections gives way to the run that needs the same account.
    for (const w of this.#open.values())
      if (w.tab !== tab && w.tab.runId === null && isAt(w, account)) this.lost(w.tab.id, 'superseded');
    return this.#raise(tab, 'sign_in', { typed }, (t, until) => {
      // At most one card for a connection (R-157). One that another run left is written again for this one.
      const old = t
        .prepare(
          `SELECT id FROM cards WHERE kind = 'sign_in' AND state = 'open' AND json_extract(body, '$.accountId') = ?`,
        )
        .all([account]);
      for (const { id } of old) t.updateCard(String(id), { state: 'superseded' });
      const at = { label, address: origin, computer: computerOf(tab.space), tab: tab.id, until };
      const site = asksSame ? { ...at, asksSame } : at;
      return this.#card(t, tab, 'sign_in', { accountId: account, reason: 'expired', of: 'site', site });
    });
  }

  #raise(
    tab: OpenTab,
    kind: Kind,
    o: AskMore & { typed?: TypedLogin | null },
    make: (t: Tx, until: number) => string,
  ): Waiting {
    const there = this.#open.get(tab.id);
    if (there !== undefined) return there;
    const until = Math.min(o.until ?? Infinity, this.#p.clock.now() + WAIT_MS);
    if (kind === 'challenge' && o.isOver === undefined) {
      const key = `${tab.runId ?? ''} ${siteOf(tab)}`;
      this.#met.set(key, (this.#met.get(key) ?? 0) + 1);
    }
    // A minute more than the card, so that the page is still there when whoever waits hears of the end.
    try {
      this.#p.pin(tab.id, until + 60_000, kind);
    } catch (e) {
      if (!(e instanceof XinuError && e.details?.['reason'] === 'pin_limit')) throw e;
      const why = 'two other pages wait for the owner already, so this check gets no card';
      throw new XinuError('challenge', why, { reason: 'pin_limit' });
    }
    let cardId = o.cardId ?? '';
    try {
      if (cardId === '') cardId = this.#p.store().tx((t) => make(t, until));
    } catch (e) {
      this.#p.unpin(tab.id);
      throw e;
    }
    const mine: Waiting = {
      ...{ kind, tab, cardId, until, busy: null, again: false, same: false, timer: null },
      typed: o.typed ?? null,
      isOver: o.isOver ?? null,
      end: Promise.withResolvers<ChallengeEnd>(),
    };
    mine.end.promise.catch(() => undefined);
    this.#open.set(tab.id, mine);
    this.#arm(mine);
    return mine;
  }

  #card(t: Tx, tab: OpenTab, kind: Kind, body: Json): string {
    const { runId, space } = tab;
    const run =
      runId === null ? undefined : t.prepare('SELECT thread_id FROM runs WHERE id = ?').get([runId]);
    // The owner began it in Connections: the card stands where they read of everything else.
    const threadId =
      runId === null && kind === 'sign_in' ? noticeThread(t, [space]) : String(run?.['thread_id'] ?? '');
    if (threadId === null)
      throw new XinuError('conflict', 'write to a bot of this space once, then sign in', {
        reason: 'no_chat',
      });
    if (threadId === '') throw new XinuError('conflict', 'nobody waits for this page');
    return t.putCard({
      ...{ createdBy: 'engine', threadId, ...(runId === null ? {} : { runId }) },
      ...{ labels: { ...NONE, spaces: [tab.space] } },
      ...({ kind, body } as { kind: 'challenge'; body: never }),
    });
  }

  #arm(w: Waiting): void {
    w.timer?.cancel();
    const left = w.until - this.#p.clock.now();
    // A sign-in is looked at when the owner says that it is done: until then nothing of the page is read.
    const next = w.kind === 'challenge' ? Math.min(LOOK_MS, left) : left;
    w.timer = this.#p.clock.setTimer(Math.max(0, next), () => void this.look(w.tab.id));
  }

  /** Looks once. */
  async look(
    tab: string,
    { asked = null, same = false }: { asked?: Asker; same?: boolean } = {},
  ): Promise<boolean> {
    const w = this.#open.get(tab);
    if (w === undefined) return true;
    if (asked === 'owner') w.same = same;
    if (this.#p.clock.now() >= w.until) {
      this.#settle(w, { end: 'expired', by: 'clock' });
      return false;
    }
    if (w.busy !== null) {
      w.again ||= asked === 'owner' && w.busy.asked !== 'owner';
      return false;
    }
    w.busy = { asked };
    try {
      const over = await (w.isOver?.() ?? this.#p.isOver(w.tab, w.kind, asked));
      // Asked after the look and right before it is written: somebody else can have signed in while it was looked.
      const typed = asked === 'owner' && typeof over !== 'boolean' ? w.typed : null;
      const isOfIt = (await typed?.isUntouched()) === true;
      if (this.#open.get(tab) !== w) return this.#ends.get(w.cardId) === 'solved';
      const seen =
        typeof over === 'boolean'
          ? over
            ? null
            : false
          : { ...over, ...(typed !== null && isOfIt ? { attempt: typed.attempt } : {}), same: w.same };
      if (seen !== false && this.#settle(w, { end: 'solved', by: asked ?? 'clock', seen }))
        return this.#ends.get(w.cardId) === 'solved';
    } catch {
      // A page that goes on by itself in this moment is looked at again.
    } finally {
      w.busy = null;
    }
    if (this.#open.get(tab) !== w) return this.#ends.get(w.cardId) === 'solved';
    if (w.again) {
      w.again = false;
      return this.look(tab, { asked: 'owner', same: w.same });
    }
    this.#arm(w);
    return false;
  }

  /** Code has signed the owner in, and says so in this transaction: the card is answered, and the run goes on. */
  signedIn(t: Tx, tab: string): void {
    const w = this.#open.get(tab);
    if (w?.kind === 'sign_in') this.#settleIn(t, w, { end: 'solved', by: 'code' });
  }

  /** The owner gives up on it, in the transaction of their answer. The card is settled there by whoever took it. */
  giveUp(t: Tx, cardId: string): void {
    const w = [...this.#open.values()].find((x) => x.cardId === cardId);
    if (w === undefined) return;
    this.#settleIn(t, w, { end: 'expired', by: 'owner', settlesCard: false });
  }
  ofCard(cardId: string): string | null {
    return [...this.#open.values()].find((w) => w.cardId === cardId)?.tab.id ?? null;
  }
  /** The sign-in to this account that waits for the owner, whoever asked for it. */
  atAccount(account: string): Pick<Waiting, 'tab' | 'cardId' | 'until' | 'end'> | null {
    return [...this.#open.values()].find((w) => isAt(w, account)) ?? null;
  }
  endOf(cardId: string): ChallengeEnd | null {
    return this.#ends.get(cardId) ?? null;
  }
  /** Its page is gone (rule 15), or its run has ended. */
  lost(tab: string, state: 'lost' | 'superseded' = 'lost'): void {
    const w = this.#open.get(tab);
    if (w !== undefined) this.#settle(w, { end: 'lost', by: 'page', state });
  }

  #settle(w: Waiting, how: HowItEnds): boolean {
    return this.#p.store().tx((t) => this.#settleIn(t, w, how));
  }
  /**
   * The one place where a card ends: with it the account, the sign-in and its link, or none of them. The run hears of it after
   * all of this. False: it does not end, for the account is another one than the one that was seen.
   */
  #settleIn(t: Tx, w: Waiting, how: HowItEnds): boolean {
    const { by, seen = null, settlesCard = true } = how;
    const went = this.#decide(t, { tab: w.tab.id, end: how.end, by, seen });
    const isByHand = how.end === 'solved' && went === null;
    if (isByHand && seen !== null && !this.#p.claim(t, seen)) return false;
    const end = how.end === 'solved' && went === false ? 'expired' : how.end;
    if (settlesCard) settle(t, w.cardId, how.state ?? (end === 'solved' ? 'resolved' : end));
    openOf(t).afterCommit.push(() => {
      if (this.#open.get(w.tab.id) !== w) return;
      w.timer?.cancel();
      this.#open.delete(w.tab.id);
      this.#ends.set(w.cardId, end);
      if (end === 'solved' && w.tab.runId !== null) this.#p.keep(w.tab.id);
      else this.#p.unpin(w.tab.id);
      w.end.resolve(end);
    });
    return true;
  }

  /**
   * At the start: what waited in a Chrome that is no more. The run hears of it by its card, so `before` settles in the same
   * transaction what the run will ask for then.
   */
  begin(before: (t: Tx) => void = () => undefined): void {
    this.#p.store().tx((t) => {
      before(t);
      const left = t
        .prepare(
          `SELECT id FROM cards WHERE state = 'open' AND (kind = 'challenge'
             OR (kind = 'sign_in' AND json_extract(body, '$.reason') = 'expired'
               AND (run_id IS NOT NULL OR json_extract(body, '$.of') = 'site')))`,
        )
        .all();
      for (const { id } of left) settle(t, String(id), 'lost');
    });
  }
  stop(): void {
    for (const w of this.#open.values()) w.timer?.cancel();
  }
}

const isAt = ({ kind, tab: { as } }: Waiting, account: string): boolean =>
  kind === 'sign_in' && as !== 'public' && as.account === account;

interface HowItEnds extends Pick<CardEnd, 'end' | 'by'> {
  seen?: Seen | null;
  settlesCard?: boolean;
  state?: 'resolved' | 'lost' | 'expired' | 'superseded';
}

function settle(t: Tx, cardId: string, state: 'resolved' | 'lost' | 'expired' | 'superseded'): void {
  const card = t.prepare('SELECT state, kind FROM cards WHERE id = ?').get([cardId]);
  if (card?.['state'] !== 'open') return;
  if (state === 'resolved') return t.updateCard(cardId, { state, resolvedBy: null });
  // Only a check can be lost; a sign-in whose page is gone is asked for again.
  t.updateCard(cardId, { state: state === 'lost' && card['kind'] === 'sign_in' ? 'expired' : state });
}
