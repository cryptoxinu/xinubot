import type { HelperParams } from '@xinu/proto';
import { plainLine } from '../computers/status.ts';
import type {
  ChangeNote,
  ComputerId,
  ComputerInfo,
  ComputerSource,
  InputEvent,
  LookCheck,
  Sink,
  StreamWant,
  Subscription,
  Viewer,
} from '../computers/types.ts';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { NodeDesks } from '../nodes/ports.ts';
import type { Clock } from '../ports.ts';
import type { Loan, Loans } from './loans.ts';

export const LENT_TOOL = 'other_mac';
/** Of each loan another one: who had the one before says nothing of the next. */
export const LENT_IDS = 'cmp_node_';
export const lentId = (loan: Loan): ComputerId => `${LENT_IDS}${loan.id}`;
/** A larger picture is none. */
const PICTURE_MOST = 2 * 1024 ** 2;
const JPEG = Buffer.from([0xff, 0xd8, 0xff]);
const NAME = 120;

/** One place that wants pictures, under a number that no other one gets. */
interface Look {
  readonly n: number;
  readonly loan: Loan;
  readonly viewer: Viewer;
  readonly sink: Sink;
  want: StreamWant;
  /** That Mac was asked for it. */
  isAsked: boolean;
  /** One call after the other, as that Mac keeps no order between two. */
  line: Promise<void>;
}
interface Frozen {
  gen: number;
  keep: string | null;
  /** The owner has typed something, so a field may hold it still. */
  isTyped: boolean;
}

export interface LentSourceParts {
  clock: Clock;
  log: () => Logger;
  loans: () => Loans;
  desks: () => NodeDesks;
}

/** What is lent of a further Mac, as a computer of the view (L54): the owner sees it, takes it and gives it back as any other. */
export class LentSource implements ComputerSource {
  readonly source = 'lent';
  readonly tools = [LENT_TOOL];
  readonly #p: LentSourceParts;
  readonly #looks = new Map<number, Look>();
  readonly #frozen = new Map<number, Frozen>();
  /** Whether a secret was being typed when the last picture was made. */
  readonly #secret = new Map<number, boolean>();
  readonly #told: ((c: ComputerInfo) => void)[] = [];
  #n = 0;

  constructor(p: LentSourceParts) {
    this.#p = p;
  }

  // -- Which there are

  list(): ComputerInfo[] {
    return this.#p
      .loans()
      .all()
      .flatMap((loan) => (loan.wish.see === null ? [] : [this.infoOf(loan)]));
  }
  infoOf(loan: Loan): ComputerInfo {
    const { mac, app, space, size, bot, runId } = loan;
    return {
      ...{ id: lentId(loan), source: this.source, space, machine: mac.id, state: 'awake', size },
      name: plainLine(`${mac.name}: ${app?.name ?? 'Screen'}`, NAME),
      work: { bot, runId },
    };
  }
  onChange(fn: (c: ComputerInfo) => void): void {
    this.#told.push(fn);
  }
  /** It was lent, or somebody has touched it, or it is over. */
  changed(loan: Loan): void {
    if (loan.wish.see === null) return;
    const info = this.infoOf(loan);
    for (const fn of this.#told) fn(info);
  }
  ended(loan: Loan): void {
    this.#frozen.delete(loan.id);
    this.#secret.delete(loan.id);
    for (const look of [...this.#looks.values()]) if (look.loan === loan) this.#looks.delete(look.n);
  }
  #find(id: ComputerId): Loan | null {
    return (
      this.#p
        .loans()
        .all()
        .find((l) => lentId(l) === id && l.wish.see !== null) ?? null
    );
  }
  #one(id: ComputerId): Loan {
    const loan = this.#find(id);
    if (loan === null) throw new XinuError('not_found', 'this Mac is not lent any more');
    return loan;
  }

  start(id: ComputerId): Promise<ComputerInfo> {
    return Promise.try(() => this.infoOf(this.#one(id)));
  }
  /** It is the owner's own Mac, which goes to sleep for nobody. "End" gives it back (`POST /nodes/{id}/end`). */
  stop(id: ComputerId): Promise<void> {
    return Promise.try(() => {
      this.#one(id);
      throw new XinuError('conflict', 'a bot is at work in it; stop it first');
    });
  }

  // -- The picture

  subscribe(id: ComputerId, viewer: Viewer, want: StreamWant, sink: Sink): Subscription {
    const loan = this.#one(id);
    const isWhole = (w: StreamWant): void => {
      if (w.at !== undefined || w.cut !== undefined)
        throw new XinuError('not_found', 'this is no part of that Mac');
    };
    isWhole(want);
    this.#n += 1;
    const look: Look = {
      ...{ n: this.#n, loan, viewer, want, sink, isAsked: false, line: Promise.resolve() },
    };
    this.#looks.set(look.n, look);
    this.#settle(look);
    return {
      want: (w) => {
        isWhole(w);
        const isSame = JSON.stringify(w) === JSON.stringify(look.want);
        look.want = w;
        if (!isSame) this.#ask(look);
      },
      // Each picture is a whole one, and that Mac makes one at once for a look that it is asked for again.
      keyframe: () => this.#ask(look),
      close: () => {
        this.#looks.delete(look.n);
        this.#settle(look);
      },
    };
  }
  /** While the owner has it only they see it. The view judges that too; here nothing is drawn for anybody else. */
  #maySee({ n, loan, viewer }: Look): boolean {
    const frozen = this.#frozen.get(loan.id);
    return this.#looks.has(n) && (frozen === undefined || frozen.keep === viewer.deviceId);
  }
  #settle(look: Look): void {
    if (this.#maySee(look) === look.isAsked) return;
    if (!look.isAsked) return this.#ask(look);
    look.isAsked = false;
    const { n, loan } = look;
    this.#next(look, () =>
      this.#p.desks().call(loan.mac.id, 'desk', 'node.desk_unlook', { lend: loan.id, look: n }),
    );
  }
  #ask(look: Look): void {
    if (!this.#maySee(look)) return;
    look.isAsked = true;
    const { n, loan } = look;
    this.#next(look, () => {
      const { maxEdge, fps, kbps } = look.want;
      return this.#p
        .desks()
        .call(loan.mac.id, 'desk', 'node.desk_look', { lend: loan.id, look: n, maxEdge, fps, kbps });
    });
  }
  #next(look: Look, call: () => Promise<unknown>): void {
    look.line = look.line.then(async () => {
      if (!this.#p.loans().isOn(look.loan)) return;
      try {
        await call();
      } catch (e) {
        this.#p.log().error('lent.view', e);
      }
    });
  }

  /** A picture of that Mac. False: nobody looks through this capture any more. */
  frame(mac: string, p: HelperParams['node.desk_frame']): boolean {
    const look = this.#looks.get(p.look);
    if (look === undefined || look.loan.id !== p.lend || look.loan.mac.id !== mac || !this.#maySee(look))
      return false;
    const { loan, viewer, sink } = look;
    const data = Buffer.from(p.data, 'base64');
    if (data.byteLength > PICTURE_MOST || !data.subarray(0, JPEG.length).equals(JPEG)) {
      this.#p.log().info('lent.no_picture', { characters: p.data.length });
      return true;
    }
    this.#secret.set(loan.id, p.secure ?? true);
    // What somebody does there with their own hands is nothing for the bot.
    if (loan.heldAt !== null && viewer.deviceId === BOT) return true;
    // Where a secret is being typed nobody looks but the one who types it.
    if (p.secure === true && !this.#frozen.has(loan.id)) return true;
    const isSecret = p.secure ?? true;
    const { width, height } = loan.size;
    const origin = plainLine(p.app ?? '', NAME);
    const { x, y } = p.cursor ?? { x: -1, y: -1 };
    const isOn = x >= 0 && y >= 0 && x <= width && y <= height;
    sink(
      {
        ...{ n: 0, gen: 0, t: this.#p.clock.now(), key: true, width, height },
        ...{ sensitive: isSecret, secureFocus: isSecret },
        ...(origin === '' ? {} : { origin }),
        ...(isOn ? { cursor: { x, y } } : {}),
      },
      data,
    );
    return true;
  }

  // -- The owner's control in the view. The gate judges, and this carries it out.

  async freeze(id: ComputerId, gen: number, keep: Viewer | null): Promise<void> {
    const loan = this.#find(id);
    if (loan === null) return;
    const isTyped = keep === null || this.#frozen.get(loan.id)?.isTyped === true;
    this.#frozen.set(loan.id, { gen, keep: keep?.deviceId ?? null, isTyped });
    this.#settleAll(loan);
    await this.#p.desks().call(loan.mac.id, 'desk', 'node.desk_freeze', { lend: loan.id, gen, frozen: true });
  }
  async thaw(id: ComputerId, gen: number): Promise<void> {
    const loan = this.#find(id);
    const frozen = loan === null ? undefined : this.#frozen.get(loan.id);
    if (loan === null || frozen === undefined || frozen.gen > gen) return;
    this.#frozen.delete(loan.id);
    this.#settleAll(loan);
    try {
      await this.#p
        .desks()
        .call(loan.mac.id, 'desk', 'node.desk_freeze', { lend: loan.id, gen, frozen: false });
    } catch (e) {
      // Nobody can say who has it there, so the bot does not go on in it.
      void this.#p.loans().end(loan.runId, 'failed');
      throw e;
    }
  }
  #settleAll(loan: Loan): void {
    for (const look of this.#looks.values()) if (look.loan === loan) this.#settle(look);
  }
  /** The screen of a Mac has no part that could be given alone, so every take of it is signed. */
  allowed(): boolean {
    return false;
  }
  scopeKey(): null {
    return null;
  }

  async input(id: ComputerId, event: InputEvent): Promise<void> {
    const loan = this.#one(id);
    const frozen = this.#frozen.get(loan.id);
    if (frozen === undefined || frozen.keep === null)
      throw new XinuError('stale_control', 'nobody has taken this computer');
    if (event.kind === 'text' || (event.kind === 'key' && event.down)) frozen.isTyped = true;
    await this.#p.desks().call(loan.mac.id, 'desk', 'node.desk_input', { lend: loan.id, event });
  }
  async releaseAll(id: ComputerId): Promise<void> {
    const loan = this.#find(id);
    if (loan !== null)
      await this.#p.desks().call(loan.mac.id, 'desk', 'node.desk_release', { lend: loan.id });
  }
  lookCheck(id: ComputerId): Promise<LookCheck> {
    return Promise.try(() => {
      const loan = this.#one(id);
      const why: LookCheck['why'] = [
        ...(this.#frozen.get(loan.id)?.isTyped === true ? (['filled_field'] as const) : []),
        ...(this.#secret.get(loan.id) === true ? (['password_field'] as const) : []),
      ];
      return { ok: why.length === 0, why };
    });
  }
  /** It is the owner's own Mac: nothing of theirs is closed there. */
  closeOwnerItems(): Promise<void> {
    return Promise.resolve();
  }
  note(id: ComputerId, fromGen: number): Promise<ChangeNote> {
    return Promise.try(() => {
      const gen = this.#frozen.get(this.#one(id).id)?.gen ?? fromGen;
      return { fromGen, toGen: gen, before: [], after: [] };
    });
  }
}
/** As whom the hands of a bot look (`desk/hands.ts`). */
const BOT = 'bot';
