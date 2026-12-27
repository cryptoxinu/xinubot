import { ConnectionError } from '../../../connections/oauth.ts';
import { changeRow, findRow, stateOf } from '../../../connections/rows.ts';
import type { Connections } from '../../../connections/service.ts';
import type { Account, ConnectionReason } from '../../../connections/types.ts';
import { type Reader, isPaused } from '../../../engine/rows.ts';
import { XinuError } from '../../../errors.ts';
import type { Logger } from '../../../log.ts';
import type { Clock, RevocationLedger } from '../../../ports.ts';
import type { Store, Tx } from '../../../store/index.ts';
import type { MaskSecrets } from '../../shared/mask.ts';
import { TELEGRAM, botOf, hasTooManyRights, isSigned, tokenOf } from '../account.ts';
import { note, noteOf, tell, tellSetAside } from '../notices.ts';
import { CHANGED, ENDED, IN_USE, SOMEONE_ELSE, TOO_MANY_RIGHTS, toldToWait } from '../words.ts';
import { type BotClient, TokenInUse, ToldToWait } from './client.ts';
import { askedFrom, closeGap, placeOf, setPlace } from './gaps.ts';
import type { LinkerParts } from './link.ts';
import { type BotMessage, type Connection, type Update, WANTED } from './methods.ts';
import { pause } from './pause.ts';
import { digestsOf, dropMessages, editMessage, keepMessage, keptOf, withholdAll } from './store.ts';

const MINUTE = 60_000;
/** Without news the place is written this often. */
const NOTED_MS = 5 * MINUTE;
const AGAIN_MS = [1000, 5000, 15_000, MINUTE];
/** The question of a daemon that has just ended can still be open there for a moment. */
const CONFLICTS = 3;
const CONFLICT_MS = 3000;
/** The service writes to each person under this number: codes among it (rule 4). */
const SERVICE_CHAT = '777000';
/** Of these the bot can still be asked, and what it says may be what brings the connection back (rule 16). */
const NOT_ASKED: ReadonlySet<ConnectionReason | undefined> = new Set<ConnectionReason | undefined>([
  ...(['key_rejected', 'key_missing', 'expired', 'restore_not_proven', undefined] as const),
]);

export interface PollerParts {
  clock: Clock;
  store: () => Store;
  client: BotClient;
  connections: () => Pick<Connections, 'use' | 'reportFailure' | 'noteSync'>;
  leave: LinkerParts['leave'];
  ledger: () => Pick<RevocationLedger, 'append'>;
  bindingChanged: (t: Tx, account: string) => void;
  mask: MaskSecrets;
  /** Something new is there for whatever waits for messages. */
  changed: () => void;
  log: () => Logger;
}
interface Loop {
  token: string;
  end: AbortController;
  over: Promise<void>;
}
/** The account as it was when the question went out. */
interface Under {
  id: string;
  token: string;
  generation: number;
  slot: number;
}
type Took = 'went_on' | 'over';

/** Whether anything may be fetched for this account now (rules 17 and 24). */
export function mayPoll(r: Reader, id: string): Account | null {
  const a = findRow(r, id);
  if (a?.kind !== TELEGRAM || a.paused || a.state === 'removing' || botOf(a) === null) return null;
  if (isPaused(r) || !isSigned(r, id)) return null;
  return a.state === 'ok' || !NOT_ASKED.has(stateOf(a).reason) ? a : null;
}

/** Asks for the updates of each connected bot, one question at a time, and writes down what came. */
export class Poller {
  readonly #p: PollerParts;
  readonly #loops = new Map<string, Loop>();
  #stopped = false;

  constructor(p: PollerParts) {
    this.#p = p;
  }

  /** All that may be asked, at the start and once a pause of everything is over. */
  resume(): void {
    const rows = this.#p.store().readTx((r) =>
      r
        .prepare('SELECT id FROM accounts WHERE kind = ? ORDER BY id')
        .all([TELEGRAM])
        .flatMap((x) => mayPoll(r, String(x['id'])) ?? []),
    );
    for (const a of rows) {
      if (a.state === 'ok')
        this.start(a).catch((e: unknown) => this.#p.log().error('telegram.start', e, { account: a.id }));
      // Its token is given to nobody but the look that finds out how it is, which hands it on to here.
      else this.#p.connections().reportFailure(a.id, 'key_rejected');
    }
  }
  async start(a: Pick<Account, 'id' | 'space'>): Promise<void> {
    const token = await this.#p.connections().use(a.id, a.space, (c) => Promise.resolve(tokenOf(c)));
    this.begin(a.id, token);
  }
  /** With the token of the sign-in that is in force. Nothing happens when that is asked with already. */
  begin(id: string, token: string): void {
    const known = this.#loops.get(id);
    if (known?.token === token && !known.end.signal.aborted) return;
    known?.end.abort();
    if (this.#stopped || this.#p.store().readTx((r) => mayPoll(r, id)) === null) return;
    const end = new AbortController();
    const over = (known?.over ?? Promise.resolve())
      .then(() => this.#run(id, token, end.signal))
      .catch((e: unknown) => this.#p.log().error('telegram.poll', e, { account: id }))
      .finally(() => {
        if (this.#loops.get(id)?.end === end) this.#loops.delete(id);
      });
    this.#loops.set(id, { token, end, over });
  }
  async end(id: string): Promise<void> {
    const loop = this.#loops.get(id);
    loop?.end.abort();
    await loop?.over;
  }
  async stop(): Promise<void> {
    this.#stopped = true;
    await Promise.all([...this.#loops.keys()].map((id) => this.end(id)));
  }

  async #run(id: string, token: string, signal: AbortSignal): Promise<void> {
    const { clock, client } = this.#p;
    const met = { conflicts: 0, failures: 0 };
    while (!signal.aborted) {
      const at = this.#p.store().readTx((r) => {
        const a = mayPoll(r, id);
        return a === null
          ? null
          : {
              generation: a.generation,
              slot: stateOf(a).inForce,
              next: askedFrom(placeOf(r, id), clock.now()),
            };
      });
      if (at === null) return;
      try {
        const all = await client.updates(token, { next: at.next, wanted: WANTED, signal });
        [met.conflicts, met.failures] = [0, 0];
        const under = { id, token, generation: at.generation, slot: at.slot };
        if ((await this.#took(under, all, { asked: at.next, signal })) === 'over') return;
      } catch (e) {
        if (signal.aborted) return;
        const ms = this.#failed({ id, slot: at.slot }, e, met);
        if (ms === null) return;
        await pause(clock, ms, signal);
      }
    }
  }

  /** How long to wait, or null when it is no use. */
  #failed(
    { id, slot }: Pick<Under, 'id' | 'slot'>,
    e: unknown,
    met: { conflicts: number; failures: number },
  ): number | null {
    const { store } = this.#p;
    const report = (reason: ConnectionReason): void =>
      this.#p.connections().reportFailure(id, reason, undefined, slot);
    if (e instanceof TokenInUse) {
      met.conflicts += 1;
      if (met.conflicts < CONFLICTS) return CONFLICT_MS;
      this.#say(id, IN_USE);
      report('key_rejected');
      return null;
    }
    if (e instanceof ConnectionError && e.reason === 'key_rejected') {
      report('key_rejected');
      return null;
    }
    if (e instanceof ToldToWait) {
      if (e.ms >= MINUTE) this.#say(id, toldToWait(Math.ceil(e.ms / MINUTE)));
      return e.ms;
    }
    if (e instanceof XinuError && e.code === 'paused' && store().readTx(isPaused)) return null;
    const isNetwork =
      e instanceof ConnectionError || (e instanceof XinuError && ['timeout', 'tool_failed'].includes(e.code));
    if (isNetwork) report('server_unreachable');
    else this.#p.log().error('telegram.update', e, { account: id });
    met.failures += 1;
    return AGAIN_MS[Math.min(met.failures, AGAIN_MS.length) - 1] ?? MINUTE;
  }
  #say(id: string, text: string): void {
    this.#p.store().tx((t) => {
      const a = findRow(t, id);
      if (a !== null) tell(t, a, text);
    });
  }

  async #took(
    under: Under,
    all: readonly Update[],
    { asked, signal }: { asked: number | null; signal: AbortSignal },
  ): Promise<Took> {
    const { clock, store } = this.#p;
    const isOver = store().tx((t) => {
      const a = this.#still(t, under);
      if (a === null) return true;
      const [now, place] = [clock.now(), placeOf(t, under.id)];
      const wasAway = closeGap(t, a, now);
      // An empty answer to a place says that the service has dropped everything before it.
      const next = all.length === 0 ? null : asked;
      if (wasAway || place === null || place.next !== next || now - place.at >= NOTED_MS)
        setPlace(t, under.id, next, now);
      return false;
    });
    if (isOver) return 'over';
    let hasNews = false;
    for (const u of all) {
      if (signal.aborted) return 'over';
      const came = await this.#one(under, u, signal);
      if (came === 'over') return 'over';
      if (came === 'news') hasNews = true;
    }
    if (hasNews) this.#p.changed();
    if (all.length > 0) this.#p.connections().noteSync(under.id);
    return 'went_on';
  }

  /** Null when the account was paused, taken away or connected anew since: what came then counts for nothing. */
  #still(t: Tx, { id, generation }: Under): Account | null {
    const a = mayPoll(t, id);
    return a?.generation === generation ? a : null;
  }

  /** What one update says and the place behind it are written together. */
  async #one(under: Under, u: Update, signal: AbortSignal): Promise<'over' | 'news' | 'went_on'> {
    const { clock, store } = this.#p;
    const { id } = under;
    if (u.kind === 'deleted' && !(await this.#wroteDown(under, u))) return 'over';
    if (u.kind === 'membership' && u.isIn) await this.#p.leave(id, under.token, u.chat, signal);
    const after: { look: boolean } = { look: false };
    const came = store().tx((t) => {
      const a = this.#still(t, under);
      const bot = a === null ? null : botOf(a);
      if (a === null || bot === null) return 'over';
      setPlace(t, id, u.id + 1, clock.now());
      switch (u.kind) {
        case 'connection':
          after.look = this.#connected(t, a, u.connection);
          under.generation = findRow(t, id)?.generation ?? under.generation;
          return 'went_on';
        case 'message':
        case 'edited': {
          const m = u.message;
          if (!isTheirs(m, bot)) return 'went_on';
          const [now, { mask }] = [clock.now(), this.#p];
          if (u.kind === 'edited') {
            editMessage(t, id, m, { mask, now });
            return 'went_on';
          }
          const isOwn = m.isByBot || m.from.id !== m.chat.id;
          return keepMessage(t, a, m, { isOwn, mask, now }) && !isOwn ? 'news' : 'went_on';
        }
        case 'deleted':
          if (u.connectionId === bot.connectionId) dropMessages(t, id, u.chat, u.messageIds);
          return 'went_on';
        case 'membership':
        case 'to_bot':
        case 'other':
          return 'went_on';
      }
    });
    if (after.look) this.#p.connections().reportFailure(id, 'key_rejected');
    return came;
  }
  /** The line of the ledger comes before the row goes, so that no older copy brings it back (rule 19). */
  async #wroteDown(under: Under, u: Extract<Update, { kind: 'deleted' }>): Promise<boolean> {
    const digests = this.#p.store().tx((t) => {
      const a = this.#still(t, under);
      const bot = a === null ? null : botOf(a);
      if (bot === null) return null;
      if (u.connectionId !== bot.connectionId) return [];
      return digestsOf(t, under.id, u.chat, keptOf(t, under.id, u.chat, u.messageIds));
    });
    if (digests === null) return false;
    if (digests.length > 0)
      await this.#p.ledger().append({
        ...{ v: 1, kind: 'service_delete', id: `tgd:${under.id}:${u.id}` },
        ...{ at: this.#p.clock.now(), account: under.id, digests },
      });
    return true;
  }

  /** Whether the connection has to be looked at after the commit (rules 16 and 22). */
  #connected(t: Tx, a: Account, c: Connection): boolean {
    const bot = botOf(a);
    const now = this.#p.clock.now();
    if (bot === null) return false;
    if (c.user.id !== bot.userId) {
      if (noteOf(t, a.id, STRANGER) === null) {
        tell(t, a, SOMEONE_ELSE);
        note(t, a.id, STRANGER, { at: now }, now);
      }
      return false;
    }
    // The end of an earlier one says nothing of the one in force.
    if (!c.isEnabled && c.id !== bot.connectionId) return false;
    const [was, is] = [bot.rights, c.rights].map((r) => JSON.stringify(r.toSorted()));
    if (c.isEnabled && c.id === bot.connectionId && was === is) return false;
    withholdAll(t, a.id);
    changeRow(t, this.#p.clock, a.id, {
      ends: true,
      config: { connectionId: c.isEnabled ? c.id : '', rights: c.rights },
    });
    this.#p.bindingChanged(t, a.id);
    const why = !c.isEnabled ? `${ENDED} ` : hasTooManyRights(c.rights) ? `${TOO_MANY_RIGHTS} ` : '';
    tellSetAside(t, a, `${why}${CHANGED}`, now);
    return true;
  }
}
const STRANGER = 'telegram.stranger';

/** A private chat under the connection in force, and neither the one of the service itself nor the owner's own (rule 3). */
const isTheirs = (m: BotMessage, bot: { connectionId: string; userId: string }): boolean =>
  bot.connectionId !== '' &&
  m.connectionId === bot.connectionId &&
  m.chat.type === 'private' &&
  m.chat.id !== SERVICE_CHAT &&
  m.chat.id !== bot.userId;
