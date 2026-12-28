import { randomBytes, timingSafeEqual } from 'node:crypto';
import { findRow } from '../../../connections/rows.ts';
import { ConnectionError } from '../../../connections/oauth.ts';
import { isPaused } from '../../../engine/rows.ts';
import type { Logger } from '../../../log.ts';
import type { Clock } from '../../../ports.ts';
import type { Store } from '../../../store/index.ts';
import { botOf, hasTooManyRights, isSigned } from '../account.ts';
import { IN_USE, UNKNOWN_TOKEN } from '../words.ts';
import { type BotClient, TokenInUse, ToldToWait } from './client.ts';
import { type Connection, type Me, type Person, type Update, WANTED_AT_SETUP } from './methods.ts';
import { pause } from './pause.ts';

const MINUTE = 60_000;
/** So long a link is good, once (rule 15). */
const LINK_MS = 10 * MINUTE;
/** So long the bot is asked after the owner was last at the sheet. */
const OPEN_MS = 60 * MINUTE;
const AGAIN_MS = 5000;
const MOST_CONNECTIONS = 50;
/** Of connections from before the link, which only a message names. */
const MOST_LOOKUPS = 20;

interface Session {
  token: string;
  me: Me;
  nonce: { value: string; until: number } | null;
  user: Person | null;
  /** Who opened the link of a bot that is connected to somebody else. */
  other: Person | null;
  /** Of whoever has connected the bot: ids and rights, and no name but that of the one user of the link. */
  connections: Map<string, Omit<Connection, 'user'> & { userId: string }>;
  lookups: number;
  until: number;
  next: number | null;
  trouble: string | null;
  /** The sheet has said it. Until then it stands, so that a program that polls with this token is not disturbed again. */
  isTold: boolean;
  /** While it asks. */
  asks: AbortController | null;
}
/** How far it is: who has opened the link, and what they have connected. */
export type Standing =
  /** The token is no good. */
  | { is: 'trouble'; why: string }
  | { is: 'unopened' }
  /** Somebody else than whoever this connection is for. */
  | { is: 'another'; name: string }
  | { is: 'opened'; name: string }
  | { is: 'too_many_rights' }
  | { is: 'ready' };
/** Who opened the link, and their own connection of this bot. */
export interface Linked {
  me: Me;
  user: Person;
  connection: Omit<Connection, 'user'>;
  /** The first update that nobody has dealt with. */
  next: number | null;
}
export interface LinkerParts {
  clock: Clock;
  store: () => Store;
  client: BotClient;
  /** Takes the bot out of a group. */
  leave: (
    account: string,
    token: string,
    chat: { id: string; title: string },
    signal: AbortSignal,
  ) => Promise<void>;
  /** Something happened in Telegram that the sheet waits for. */
  moved: (account: string) => void;
  log: () => Logger;
}

/**
 * The one-use link and the connection behind it (rule 15). All of it is in memory alone: until the user of the link is known,
 * and their connection, nothing of what anybody writes to the bot is kept, and a restart begins again.
 */
export class Linker {
  readonly #p: LinkerParts;
  readonly #sessions = new Map<string, Session>();
  readonly #over = new Set<Promise<void>>();

  constructor(p: LinkerParts) {
    this.#p = p;
  }

  /** The link that is open and that nobody has used, so that two devices show the same one, or a new one. */
  open(account: string, token: string, me: Me): string {
    const known = this.#sessions.get(account);
    const isSame = known?.token === token;
    if (!isSame) this.end(account);
    const s: Session = isSame
      ? known
      : {
          ...{ token, me, nonce: null, user: null, other: null, connections: new Map(), lookups: 0 },
          ...{ until: 0, next: null, trouble: null, isTold: false, asks: null },
        };
    this.#sessions.set(account, s);
    // Whoever has pressed Start stays, as that may come in while the sheet asks for the link once more.
    s.other = null;
    if (s.isTold) [s.trouble, s.isTold] = [null, false];
    const link = this.#linkOf(s);
    this.#ask(account, s);
    return link;
  }
  #linkOf(s: Session): string {
    const now = this.#p.clock.elapsed();
    // One that is over soon is not worth opening any more.
    if (s.nonce === null || s.nonce.until - now < LINK_MS / 2)
      s.nonce = { value: randomBytes(32).toString('base64url'), until: now + LINK_MS };
    return `https://t.me/${s.me.username}?start=${s.nonce.value}`;
  }

  /** Null when no link is open. */
  standing(account: string): Standing | null {
    const s = this.#sessions.get(account);
    if (s === undefined) return null;
    if (s.trouble !== null) {
      s.isTold = true;
      return { is: 'trouble', why: s.trouble };
    }
    this.#ask(account, s);
    if (s.other !== null) return { is: 'another', name: s.other.name };
    if (s.user === null) return { is: 'unopened' };
    const own = connectionOf(s);
    if (own === null) return { is: 'opened', name: s.user.name };
    return { is: hasTooManyRights(own.rights) ? 'too_many_rights' : 'ready' };
  }
  /** Null until the user of the link has connected this very bot, with no more rights than it needs. */
  linked(account: string, bot: string): Linked | null {
    const s = this.#sessions.get(account);
    if (s === undefined || s.me.id !== bot || !isReady(s) || s.user === null) return null;
    const connection = connectionOf(s);
    return connection === null ? null : { me: s.me, user: s.user, connection, next: s.next };
  }

  end(account: string): void {
    const s = this.#sessions.get(account);
    this.#sessions.delete(account);
    s?.asks?.abort();
  }
  async stop(): Promise<void> {
    for (const id of this.#sessions.keys()) this.end(id);
    await Promise.allSettled(this.#over);
  }

  #isAllowed(account: string): boolean {
    return this.#p.store().readTx((r) => {
      const a = findRow(r, account);
      return a !== null && a.state !== 'removing' && !a.paused && !isPaused(r) && isSigned(r, account);
    });
  }
  #ask(account: string, s: Session): void {
    s.until = this.#p.clock.elapsed() + OPEN_MS;
    if (s.asks !== null || s.trouble !== null || isReady(s) || !this.#isAllowed(account)) return;
    const end = new AbortController();
    s.asks = end;
    const work = this.#loop(account, s, end.signal)
      .catch((e: unknown) => this.#p.log().error('telegram.link', e, { account }))
      .finally(() => {
        s.asks = null;
        this.#over.delete(work);
      });
    this.#over.add(work);
  }
  async #loop(account: string, s: Session, signal: AbortSignal): Promise<void> {
    const { clock, client } = this.#p;
    while (!signal.aborted && !isReady(s) && s.until > clock.elapsed() && this.#isAllowed(account)) {
      try {
        const all = await client.updates(s.token, { next: s.next, wanted: WANTED_AT_SETUP, signal });
        if (all.length === 0) s.next = null;
        const before = progress(s);
        for (const u of all) {
          if (signal.aborted || isReady(s)) break;
          await this.#took(account, s, u, signal);
          s.next = u.id + 1;
        }
        if (progress(s) !== before && !signal.aborted) this.#p.moved(account);
      } catch (e) {
        if (signal.aborted) return;
        if (e instanceof TokenInUse) s.trouble = IN_USE;
        else if (e instanceof ConnectionError && e.reason === 'key_rejected') s.trouble = UNKNOWN_TOKEN;
        if (s.trouble !== null) {
          this.#p.moved(account);
          return;
        }
        await pause(clock, e instanceof ToldToWait ? e.ms : AGAIN_MS, signal);
      }
    }
  }
  async #took(account: string, s: Session, u: Update, signal: AbortSignal): Promise<void> {
    switch (u.kind) {
      case 'to_bot':
        return this.#opened(account, s, u.from, u.text);
      case 'connection': {
        const { user, ...c } = u.connection;
        return remember(s, { ...c, userId: user.id });
      }
      case 'message': {
        const id = u.message.connectionId;
        if (s.connections.has(id) || s.lookups >= MOST_LOOKUPS) return;
        s.lookups += 1;
        const found = await this.#p.client.connection(s.token, id, signal);
        if (found !== null) {
          const { user, ...c } = found;
          remember(s, { ...c, userId: user.id });
        }
        return;
      }
      case 'membership':
        if (u.isIn) await this.#p.leave(account, s.token, u.chat, signal);
        return;
      case 'edited':
      case 'deleted':
      case 'other':
        return;
    }
  }
  /** Whoever has the link open is the user. Whatever else is written to the bot changes nothing. */
  #opened(account: string, s: Session, from: Person, text: string): void {
    const { nonce } = s;
    if (nonce === null || nonce.until <= this.#p.clock.elapsed()) return;
    if (!isSameText(text, `/start ${nonce.value}`)) return;
    s.nonce = null;
    const known = this.#p.store().readTx((r) => findRow(r, account));
    const pinned = known === null ? null : botOf(known);
    if (pinned !== null && pinned.userId !== from.id) s.other = from;
    else [s.user, s.other] = [from, null];
  }
}

const isSameText = (a: string, b: string): boolean => {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && timingSafeEqual(x, y);
};
function remember(s: Session, c: Omit<Connection, 'user'> & { userId: string }): void {
  // The newest stands last.
  s.connections.delete(c.id);
  s.connections.set(c.id, c);
  const [oldest] = s.connections.keys();
  if (s.connections.size > MOST_CONNECTIONS && oldest !== undefined) s.connections.delete(oldest);
}
function connectionOf(s: Session): Omit<Connection, 'user'> | null {
  const own = [...s.connections.values()].findLast((c) => c.userId === s.user?.id && c.isEnabled);
  return own === undefined ? null : { id: own.id, isEnabled: true, rights: own.rights };
}
/** Changes with whatever the sheet shows. Of strangers it says nothing. */
const progress = (s: Session): string =>
  JSON.stringify([s.user?.id, s.other?.id, connectionOf(s)?.id, connectionOf(s)?.rights]);
function isReady(s: Session): boolean {
  const own = connectionOf(s);
  return own !== null && !hasTooManyRights(own.rights);
}
