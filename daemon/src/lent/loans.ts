import type { HelperParams, VmProgram } from '@xinu/proto';
import { pause } from '../clock.ts';
import { ACTIVE, type Reader } from '../engine/rows.ts';
import { Unlogged, XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { NodeInfo, Nodes } from '../nodes/ports.ts';
import type { Lending } from '../policy/node-items.ts';
import type { Clock } from '../ports.ts';
import type { Store } from '../store/index.ts';

/** Without a step of the work the Mac is the owner's alone again. A yes that came later lends it anew without a question. */
export const IDLE_MS = 30 * 60_000;
/** So long the work waits when somebody is at that Mac, and is over then. */
export const HELD_MS = 10 * 60_000;
/** So long one call stands still for it. It ends before the time of the call itself does. */
export const WAITS_MS = 4 * 60_000;

/** What the bot asks for, as the owner's order names it. */
export interface Wish {
  /** One program by its name or id, or `screen`. Null: nothing of the desktop. */
  see: { app: string } | 'screen' | null;
  /** The one folder in which commands may run. */
  folder: string | null;
  work: string;
}
export interface Whose {
  runId: string;
  bot: string;
  /** As that Mac shows it to its owner. */
  botName: string;
  space: string;
}
/** Why it is over. */
export type EndedBy =
  'done' | 'owner' | 'locked' | 'failed' | 'away' | 'taken_back' | 'held' | 'idle' | 'stopped';

/** One Mac, lent for one run. */
export interface Loan extends Whose {
  /** Another one each time, also after a new start of the daemon. */
  readonly id: number;
  readonly mac: NodeInfo;
  readonly wish: Wish;
  /** The one program, as that Mac named it. */
  readonly app: VmProgram | null;
  readonly folder: string | null;
  readonly size: { width: number; height: number; scale: number };
  readonly since: number;
  /** Somebody is at that Mac, since then. */
  heldAt: number | null;
  /** Rises when they have let it go on. What was seen before that counts no more. */
  turn: number;
  /** The last number of a command. */
  jobs: number;
}

export interface LoansParts {
  clock: Clock;
  log: () => Logger;
  store: () => Store;
  nodes: () => Nodes;
  /** In what is shown of the computers something has changed. */
  changed(loan: Loan): void;
  /** Nothing of this loan is under way any more. Before anybody is told. */
  ended(loan: Loan): void;
  /** It is over, and everybody knows. */
  gone(loan: Loan): void;
  /** Whoever was at that Mac lets the bot go on. */
  goesOn(loan: Loan): void;
}

const WHY: Readonly<Record<EndedBy, string>> = {
  done: 'you have given that Mac back: `lend` it again when the order needs it',
  owner:
    'the owner has ended this work on that Mac. Do not go on there by yourself: say how far it is, and ask when more is needed',
  locked: 'the screen of that Mac is locked, so nobody can work there: tell the owner how far it is',
  failed: 'that Mac could not go on: `lend` it again once, and tell the owner when that does not help',
  away: 'that Mac is not connected any more: tell the owner how far it is',
  taken_back: 'the owner has taken back that this Mac may be lent',
  held: 'somebody was at that Mac for ten minutes, so the work there is over: tell the owner how far it is',
  idle: 'nothing was done on that Mac for half an hour, so it was given back: `lend` it again',
  stopped: 'everything was stopped for a while, so that Mac was given back: `lend` it again',
};
/** After these the run may not lend again by the yes that it had. */
const NEEDS_NEW_YES: ReadonlySet<EndedBy> = new Set(['owner', 'taken_back', 'held']);

/**
 * All that stands on the sheet of a loan. Another piece of work is another sheet, also with the same program, and it is
 * another one as soon as a letter differs. A program may have any name, so the whole screen is no name of one.
 */
const keyOf = (mac: string, { see, folder, work }: Wish): string =>
  JSON.stringify([
    ...[mac, see === null || see === 'screen' ? see : { app: see.app.toLowerCase() }, folder],
    work.replace(/\s+/g, ' ').trim(),
  ]);
export const lendingsOf = ({ see, folder }: Wish): Lending[] => [
  ...(see === null ? [] : (['desk'] as const)),
  ...(folder === null ? [] : (['shell'] as const)),
];

/**
 * Which further Mac is lent, for which work of which run (R-730). One run at a time has a Mac, and one Mac at a time is lent to
 * a run. It lives here and in that Mac alone: after a new start of either nothing is lent.
 */
export class Loans {
  readonly #p: LoansParts;
  readonly #byRun = new Map<
    string,
    { loan: Loan; idle: { cancel(): void }; held: { cancel(): void } | null }
  >();
  /** What the owner has said yes to in a run that still goes on. */
  readonly #yes = new Map<string, Set<string>>();
  readonly #over = new Map<string, EndedBy>();
  readonly #waiting = new Map<number, Set<() => void>>();
  /** Macs that are asked right now. */
  readonly #asked = new Set<string>();
  #last = 0;

  constructor(p: LoansParts) {
    this.#p = p;
  }

  all(): Loan[] {
    return [...this.#byRun.values()].map(({ loan }) => loan);
  }
  on(mac: string): Loan | null {
    return this.all().find((l) => l.mac.id === mac) ?? null;
  }
  of(runId: string): Loan | null {
    return this.#byRun.get(runId)?.loan ?? null;
  }
  /** Whether it is lent still. */
  isOn(loan: Loan): boolean {
    return this.of(loan.runId) === loan;
  }
  /** The loan of this run, which is in use now, or why there is none. */
  mine(runId: string): Loan {
    const found = this.#byRun.get(runId);
    if (found !== undefined) {
      this.#touch(found);
      return found.loan;
    }
    const over = this.#over.get(runId);
    throw new XinuError(
      'conflict',
      over === undefined ? 'no Mac is lent for this work: `lend` one first' : WHY[over],
    );
  }
  /** The owner has said yes to just this in this run. */
  hasYes(runId: string, mac: string, wish: Wish): boolean {
    return this.#yes.get(runId)?.has(keyOf(mac, wish)) === true;
  }

  /** The Mac that is meant: by its id, by its name, or the only one that may do this. */
  macFor(r: Reader, named: string | undefined, wish: Wish): NodeInfo {
    const { list, desks } = this.#macs(r);
    const what = lendingsOf(wish);
    const may = list.filter(({ id }) => what.every((w) => desks.may(r, id)[w]));
    const same = (a: string, b: string): boolean =>
      a.normalize('NFKC').trim().toLowerCase() === b.normalize('NFKC').trim().toLowerCase();
    const meant = named === undefined ? may : list.filter((m) => m.id === named || same(m.name, named));
    const [mac, ...more] = meant;
    const all = list.map((m) => JSON.stringify(m.name)).join(', ');
    if (more.length > 0)
      throw new Unlogged('invalid_argument', `which Mac is meant? There are ${all}: name one`);
    if (mac === undefined)
      throw list.length === 0
        ? new XinuError(
            'not_found',
            'the owner has connected no other Mac: they do that with Add a Mac in the app',
          )
        : named === undefined
          ? new Unlogged('policy_blocked', `${NOT_ALLOWED} There are ${all}`)
          : new Unlogged('not_found', `there is no such Mac. There are ${all}`);
    if (!may.includes(mac)) throw new XinuError('policy_blocked', NOT_ALLOWED);
    return mac;
  }
  #macs(r: Reader): { list: NodeInfo[]; desks: Nodes['desks'] } {
    const nodes = this.#p.nodes();
    return { list: nodes.list(r), desks: nodes.desks };
  }

  /** Lends it, once the owner has said so. What this run had before goes back. */
  async lend(who: Whose, mac: NodeInfo, wish: Wish): Promise<Loan> {
    const { clock } = this.#p;
    const { desks } = this.#p.nodes();
    const what = lendingsOf(wish);
    const [first] = what;
    if (first === undefined)
      throw new XinuError('invalid_argument', 'say what is lent: `app`, `screen` or `folder`');
    const can = desks.can(mac.id);
    if (mac.online && !what.every((w) => can[w]))
      throw new Unlogged(
        'permission_missing',
        `on ${JSON.stringify(mac.name)} this is turned off, or macOS does not allow it yet: the owner turns it on there, in Xinu Host under Help Another Mac's Bots`,
      );
    const there = this.on(mac.id);
    if ((there !== null && there.runId !== who.runId) || this.#asked.has(mac.id))
      throw new XinuError(
        'conflict',
        'another task is at work on that Mac; do something else first and try again later',
      );
    await this.end(who.runId, 'done');
    this.#last = Math.max(this.#last + 1, clock.now());
    const id = this.#last;
    this.#asked.add(mac.id);
    try {
      const lent = await desks.call(mac.id, first, 'node.desk_lend', {
        ...{
          lend: id,
          screen: wish.see === 'screen',
          bot: who.botName.slice(0, 100),
          work: wish.work.slice(0, 300),
        },
        ...(wish.see === null || wish.see === 'screen' ? {} : { app: wish.see.app }),
        ...(wish.folder === null ? {} : { folder: wish.folder }),
      });
      if (!this.#isGoing(who.runId)) throw new XinuError('conflict', 'this work has ended meanwhile');
      const loan: Loan = {
        ...{ ...who, id, mac, wish, app: lent.app ?? null, folder: lent.folder ?? null },
        size: { width: lent.width, height: lent.height, scale: 1 },
        ...{ since: clock.now(), heldAt: null, turn: 0, jobs: 0 },
      };
      const kept = { loan, idle: this.#idle(loan), held: null };
      this.#byRun.set(who.runId, kept);
      this.#over.delete(who.runId);
      const yes = this.#yes.get(who.runId) ?? new Set();
      this.#yes.set(who.runId, yes.add(keyOf(mac.id, wish)));
      this.#p.changed(loan);
      // Its line may have ended, or the owner may have taken it back, while it was asked.
      this.look(mac.id);
      return loan;
    } catch (e) {
      // It may have begun there although nobody heard of it.
      await this.#tellsEnd(mac.id, id);
      throw e;
    } finally {
      this.#asked.delete(mac.id);
    }
  }

  #isGoing(runId: string): boolean {
    return this.#p.store().readTx((r) => {
      const row = r.prepare('SELECT state FROM runs WHERE id = ?').get([runId]);
      return row !== undefined && (ACTIVE as readonly unknown[]).includes(row['state']);
    });
  }
  #idle(loan: Loan): { cancel(): void } {
    return this.#p.clock.setTimer(IDLE_MS, () => void this.end(loan.runId, 'idle'));
  }
  #touch(kept: { loan: Loan; idle: { cancel(): void } }): void {
    kept.idle.cancel();
    kept.idle = this.#idle(kept.loan);
  }

  /** Over at once here, and there as soon as that Mac hears it. */
  async end(runId: string, by: EndedBy): Promise<void> {
    const kept = this.#byRun.get(runId);
    if (kept === undefined) return;
    this.#byRun.delete(runId);
    kept.idle.cancel();
    kept.held?.cancel();
    this.#over.set(runId, by);
    if (NEEDS_NEW_YES.has(by)) this.#yes.delete(runId);
    const { loan } = kept;
    for (const go of this.#waiting.get(loan.id) ?? []) go();
    this.#waiting.delete(loan.id);
    // That Mac hears it first.
    const told = this.#tellsEnd(loan.mac.id, loan.id);
    this.#p.ended(loan);
    this.#p.changed(loan);
    this.#p.gone(loan);
    await told;
  }
  async #tellsEnd(mac: string, lend: number): Promise<void> {
    try {
      await this.#p.nodes().desks.end(mac, lend);
    } catch (e) {
      // It ends there by itself, at the latest with its line.
      this.#p.log().error('lent.end', e);
    }
  }
  /** Nobody asks after this run any more. */
  forget(runId: string): void {
    void this.end(runId, 'stopped');
    this.#yes.delete(runId);
    this.#over.delete(runId);
  }

  // -- What that Mac says, or what the owner does with it

  held(mac: string, { lend, held }: HelperParams['node.desk_held']): void {
    const kept = this.#byRun.get(this.on(mac)?.runId ?? '');
    if (kept === undefined || kept.loan.id !== lend || (kept.loan.heldAt !== null) === held) return;
    const { loan } = kept;
    kept.held?.cancel();
    kept.held = null;
    if (held) {
      loan.heldAt = this.#p.clock.now();
      kept.held = this.#p.clock.setTimer(HELD_MS, () => void this.end(loan.runId, 'held'));
    } else {
      loan.heldAt = null;
      loan.turn += 1;
      this.#touch(kept);
      this.#p.goesOn(loan);
      for (const go of this.#waiting.get(loan.id) ?? []) go();
      this.#waiting.delete(loan.id);
    }
    this.#p.changed(loan);
  }
  over(mac: string, { lend, by }: HelperParams['node.desk_over']): void {
    const loan = this.on(mac);
    if (loan?.id === lend) void this.end(loan.runId, by);
  }
  /** That Mac went away, or may lend something else by now. */
  look(mac: string): void {
    const loan = this.on(mac);
    if (loan === null) return;
    const nodes = this.#p.nodes();
    const { desks } = nodes;
    const [isOnline, may] = this.#p
      .store()
      .readTx((r) => [nodes.list(r).some((m) => m.id === mac && m.online), desks.may(r, mac)] as const);
    const what = lendingsOf(loan.wish);
    if (!what.every((w) => may[w])) void this.end(loan.runId, 'taken_back');
    else if (!isOnline) void this.end(loan.runId, 'away');
    else if (!what.every((w) => desks.can(mac)[w])) void this.end(loan.runId, 'owner');
  }

  /** Resolves when nobody is at that Mac. It throws once the loan is over, or when that took too long for one call. */
  async free(loan: Loan): Promise<void> {
    const { clock } = this.#p;
    const until = clock.now() + WAITS_MS;
    while (this.isOn(loan) && loan.heldAt !== null) {
      if (clock.now() >= until)
        throw new XinuError(
          'timeout',
          'somebody is at that Mac now, so you stand still there and nothing of this call was done. Do something else first, or try again in a few minutes',
        );
      const free = new AbortController();
      const go = (): void => free.abort();
      const waiting = this.#waiting.get(loan.id) ?? new Set();
      this.#waiting.set(loan.id, waiting.add(go));
      await pause(clock, until - clock.now(), free.signal);
      waiting.delete(go);
    }
    if (!this.isOn(loan)) throw new XinuError('conflict', WHY[this.#over.get(loan.runId) ?? 'stopped']);
  }

  close(): void {
    for (const { loan } of [...this.#byRun.values()]) void this.end(loan.runId, 'stopped');
  }
}
const NOT_ALLOWED =
  'The owner has not allowed this Mac to be lent for that. They choose it in the app: You, Devices, that Mac.';
