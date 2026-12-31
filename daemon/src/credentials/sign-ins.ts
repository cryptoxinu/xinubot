import { randomUUID } from 'node:crypto';
import type { FillAnswer, HelperParams, OwnerSigned, StageAnswer, StageFieldAnswer } from '@xinu/proto';
import type { CardEnd } from '../browser/challenges.ts';
import type { LoginField } from '../browser/page/login.ts';
import type { Claimed, Seen, Site } from '../browser/sites.ts';
import { NO_PAGE, type OpenTab } from '../browser/tabs.ts';
import type { SignInFailure } from '../browser/types.ts';
import { type Reader, isPaused } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Helper } from '../helper/client.ts';
import type { Logger } from '../log.ts';
import type { AuditSink, Clock } from '../ports.ts';
import { type Store, type Tx, openOf } from '../store/index.ts';
import type { SheetLogins } from '../vault/keep.ts';
import { forgetTried } from '../vault/use/rows.ts';
import { type CodeSources, LOOK_MS } from './codes.ts';
import type { Dark, Fill, Filled, FlowStep, Opened, Released } from './fill.ts';
import { linkOf, writeLink } from './link.ts';
import {
  type AttemptRow,
  type Outcome,
  type Phase,
  attemptOf,
  attemptOfStage,
  changeAttempt,
  endAttempt,
  endedBy,
  insertAttempt,
} from './rows.ts';
import { CODES_SPENT, SIGNED_IN, nextOf, wordsOf } from './words.ts';

/** So long the owner has from the tap to their signature, and the helper holds a stage. */
const STAGE_MS = 120_000;
/** So long the sign-in has from the release of the login, whatever the site asks for. The helper counts the same. */
const AFTER_RELEASE_MS = 300_000;
/** The helper gives out no more for one signature. */
const MOST_CODES = 3;
const MOST_BYTES = 1024;
/** The answer to the signature waits for so long, and by then its owner has to hear that a code is wanted. */
const ANSWERED_MS = 80_000;

type From = HelperParams['cred.stage_begin']['from'];
interface Stage {
  id: string;
  fields: LoginField[];
  got: Set<string>;
  token: string | null;
  /** One field at a time. */
  isBusy: boolean;
}
/** What is not in the row: where the sign-in takes place, and what it waits for. The row says how it stands. */
interface Attempt {
  readonly id: string;
  readonly account: string;
  readonly card: string;
  readonly device: string;
  readonly tab: OpenTab;
  readonly site: Site;
  readonly address: string;
  readonly document: string;
  readonly binding: number;
  readonly dark: Dark;
  phase: Phase;
  /** Of the clock on the wall, as the row has it. */
  endsAt: number;
  /** Another device of the owner's is about to take its place: nothing more is taken for this one. */
  yields: boolean;
  /** The one that takes fields now, and the names of all there were. */
  stage: Stage | null;
  stages: string[];
  codes: number;
  /** What is left here of the code that the owner typed last: enough to know it again, and too little to read it. */
  typed: string | null;
  /** The message with the code was looked for, which happens once. */
  hasLooked: boolean;
  /** A stage for a code is on its way. */
  isStaging: boolean;
  /** The signature that released the login. The code of the same sign-in goes with it. */
  signed: OwnerSigned | null;
  /** The owner wants it kept for the next time, and has typed this name. The rest stays with the helper. */
  keeps: { user: string | null } | null;
  forCode: Extract<Filled, { code: unknown }> | null;
  flow: FlowStep[];
  /** While code is at work in the page. */
  work: Promise<void> | null;
  timer: { cancel(): void };
  /** After its end: the helper has let go of all its stages, and the page is the owner's again. */
  dropped: Promise<void>;
}
interface Beginning {
  tab: OpenTab | null;
  readonly device: string;
  /** Two minutes from the tap, however long the page and the helper take. */
  readonly endsAt: number;
  halt: SignInFailure | null;
}

export interface SignInsParts {
  clock: Clock;
  log: Logger;
  store(): Store;
  helper(): Pick<Helper, 'call'> | null;
  audit(): AuditSink;
  /** Where the code of a sign-in can be read. Null: nowhere, and the owner types it. */
  codes(): Pick<CodeSources, 'read' | 'mark' | 'find'> | null;
  fill: Pick<Fill, 'open' | 'again' | 'run'>;
  /** The tab that this card is about, while it waits. */
  tabOf(card: string): OpenTab | null;
  siteOf(tab: OpenTab): Site | null;
  lighten(tab: OpenTab, dark: Dark): void;
  /** The card is answered in this transaction, and the run goes on after it. */
  signedIn(t: Tx, tab: OpenTab): void;
  /** Notes at the account who was seen. Null: it is another one since, and nothing is written. */
  claim(t: Tx, seen: Seen): Claimed | null;
  /** The site said in clear words that the login is wrong, and the account says so from this transaction on. */
  refused(t: Tx, account: string): void;
  /** Where a login that worked can be kept. Null: nowhere, and the sheet does not offer it. */
  vault(): SheetLogins | null;
}

/**
 * The owner signs in with a login of their device: the tab goes dark, the login goes from the device into the memory of
 * the helper, and their signature sends it into that one page (R-490, R-619). A value passes through here as bytes of one
 * request and is held by nothing.
 *
 * One sign-in is one attempt with one row, which is written before anything happens. The row is what counts: card, phone and
 * run read it, and its end is written in one transaction with that of the card. Whoever wants to stop it ends it at once;
 * whoever is at work in the page asks for that after every wait and right before a value goes in, and gives the tab back.
 */
export class SignIns {
  readonly #p: SignInsParts;
  readonly #open = new Map<string, Attempt>();
  /** Those that are about to begin, by the account. */
  readonly #beginning = new Map<string, Beginning>();
  /** Those that worked and are on their way into the vault, by their name. */
  readonly #keeping = new Map<string, Promise<void>>();

  constructor(p: SignInsParts) {
    this.#p = p;
  }

  // The stage.

  async begin(account: string, card: string, from: From, device: string): Promise<StageAnswer> {
    if (from === 'code') return this.#forCode(account, card, device);
    if (this.#beginning.has(account)) throw busy();
    const mine: Beginning = { tab: null, device, endsAt: this.#p.clock.now() + STAGE_MS, halt: null };
    this.#beginning.set(account, mine);
    try {
      return await this.#begin(account, card, from, mine);
    } finally {
      this.#beginning.delete(account);
    }
  }

  async #begin(account: string, card: string, from: From, mine: Beginning): Promise<StageAnswer> {
    const { clock, fill } = this.#p;
    const { device, endsAt } = mine;
    const link = this.#p.store().readTx((r) => {
      if (isPaused(r)) throw new XinuError('paused', 'Xinu Bot is paused');
      return linkOf(r, account);
    });
    // The new request is looked at whole before the one that is there is let go.
    const old = this.#open.get(account);
    if (old !== undefined && isTaken(old)) throw busy();
    const isDark = old?.phase === 'waiting';
    const tab = this.#p.tabOf(card);
    const site = tab === null ? null : this.#p.siteOf(tab);
    const isTheirs = tab?.hold === 'owner_sign_in' || (isDark && tab === old.tab);
    if (tab === null || !isTheirs || site?.account !== account) throw refusal('challenge_lost');
    mine.tab = tab;
    const seen = await (isDark ? fill.again(tab, site) : fill.open(tab, site));
    if ('why' in seen) throw refusal(seen.why);
    const id = randomUUID();
    const { address, document, fields } = seen;
    let stage: Stage | null = null;
    try {
      this.#mayBegin(mine, card);
      if (isDark && isTaken(old)) throw busy();
      // From here on, and before the helper lets its stage go for this one, the older one gets nothing and is given nothing.
      if (isDark) old.yields = true;
      stage = await this.#stage({ id, account, device, site, address }, from, fields);
      this.#mayBegin(mine, card);
      const a: Attempt = {
        ...{ id, account, card, device, tab, site, address, document, binding: link.binding, stage },
        dark: isDark ? old.dark : (seen as Opened).dark,
        ...{ phase: 'waiting', endsAt, yields: false, stages: [stage.id], codes: 0, isStaging: false },
        ...{ typed: null, hasLooked: false },
        ...{ signed: null, keeps: null, forCode: null, flow: [], work: null },
        ...{ timer: { cancel: () => undefined }, dropped: Promise.resolve() },
      };
      const row = { id, account, card, device, document, binding: link.binding, endsAt, stage: stage.id };
      this.#p.store().tx((t) => {
        const why = old?.device === device ? 'cancelled' : 'replaced';
        if (old !== undefined) endAttempt(t, old.id, why, clock.now());
        insertAttempt(t, { ...row, run: tab.runId, lease: tab.id }, clock.now());
      });
      if (old !== undefined) this.#leave(old);
      this.#open.set(account, a);
      this.#arm(a);
      return this.#told(a, stage, address !== link.loginUrl);
    } catch (e) {
      if (stage !== null) void this.#drop([stage.id]);
      // Its stage may have gone for this one, so nothing is left to go on with.
      if (old?.yields === true) await this.#stop(old, 'cancelled');
      if (!isDark) (seen as Opened).close();
      throw e;
    }
  }
  /** Asked after each wait: the pause, a revoked device and the end of the card can have come meanwhile. */
  #mayBegin({ halt, tab, endsAt }: Beginning, card: string): void {
    if (halt !== null) throw refusal(halt);
    if (this.#p.clock.now() >= endsAt) throw refusal('expired');
    if (this.#p.tabOf(card) !== tab || tab?.hold !== 'fill') throw refusal('challenge_lost');
  }

  async #forCode(account: string, card: string, device: string): Promise<StageAnswer> {
    const a = this.#open.get(account);
    const waits = (): boolean => a?.phase === 'code' && a.work === null;
    if (a === undefined || !waits() || a.card !== card || a.device !== device)
      throw new XinuError('conflict', 'the site waits for no code', { reason: 'no_code' });
    // The helper lets the stage before go for a new one, so none is made while something of that one is on its way.
    if (a.isStaging || a.stage?.isBusy === true) throw busy();
    a.isStaging = true;
    try {
      const stage = await this.#stage(a, 'code', ['code']);
      if (!waits()) {
        void this.#drop([stage.id]);
        throw refusal(this.#outcomeOf(a.id));
      }
      a.stages.push(stage.id);
      this.#p.store().tx((t) => {
        changeAttempt(t, a.id, { stage: stage.id });
      });
      a.stage = stage;
      return this.#told(a, stage, false);
    } finally {
      a.isStaging = false;
    }
  }

  async #stage(
    a: Pick<Attempt, 'id' | 'account' | 'device' | 'site' | 'address'>,
    from: From,
    fields: LoginField[],
  ): Promise<Stage> {
    const { stageId } = await this.#helper().call('cred.stage_begin', {
      ...{ deviceId: a.device, account: a.account, space: a.site.space, address: a.address },
      ...{ attempt: a.id, from, fields },
    });
    return { id: stageId, fields, got: new Set(), token: null, isBusy: false };
  }
  #told(a: Attempt, { id, fields }: Stage, isNew: boolean): StageAnswer {
    const until = Math.min(a.endsAt, this.#p.clock.now() + STAGE_MS);
    const canKeep = fields.includes('password') && this.#p.vault() !== null;
    const stands = { stageId: id, attempt: a.id, address: a.address, isNew, fields, until };
    return canKeep ? { ...stands, canKeep } : stands;
  }

  /**
   * One field. The last one brings the token to sign, or, for a code, what came of it. `named` is called before a code goes
   * anywhere: whoever sends that request again can be told how it went.
   */
  async put(
    stage: string,
    name: string,
    value: string,
    device: string,
    named?: () => void,
  ): Promise<StageFieldAnswer> {
    const a = this.#ofStage(stage, device);
    const s = a.stage;
    if (s?.id !== stage) throw gone('expired');
    const takes = a.phase === 'waiting' ? !a.yields : a.phase === 'code';
    if (!takes || a.work !== null || a.isStaging || s.isBusy) throw busy();
    const field = s.fields.find((f) => f === name);
    const isWrong = field === undefined || s.token !== null;
    if (isWrong || value === '' || Buffer.byteLength(value) > MOST_BYTES) {
      await this.#failed(a, s);
      throw new XinuError(
        'invalid_argument',
        isWrong ? 'this sign-in does not take that field' : 'a field has 1 to 1024 bytes',
      );
    }
    s.isBusy = true;
    try {
      await this.#helper().call('cred.stage_put', { stageId: stage, field, value });
      s.got.add(field);
      if (s.got.size === s.fields.length)
        s.token = (await this.#helper().call('cred.stage_seal', { stageId: stage })).token;
    } catch (e) {
      await this.#failed(a, s);
      throw new XinuError(e instanceof XinuError ? e.code : 'tool_failed', 'the field was not taken');
    } finally {
      s.isBusy = false;
    }
    // It ended, or got another stage, while the helper was asked.
    if (a.stage !== s) throw gone(this.#outcomeOf(a.id));
    if (s.token === null) return {};
    if (a.phase !== 'code') return { token: s.token };
    named?.();
    await this.#code(a);
    return { result: this.answer(a.id) };
  }
  /** A field that failed ends the stage. The page still waits for its code, and the owner types that once more. */
  async #failed(a: Attempt, s: Stage): Promise<void> {
    if (a.stage !== s) return;
    if (a.phase !== 'code') return this.#stop(a, 'cancelled');
    a.stage = null;
    await this.#drop([s.id]);
  }

  // The fill.

  /**
   * In the transaction that spends the owner's signature. Only when it has committed the helper is asked for the login, by
   * `run`. `body` was checked by the gateway; the helper checks `signed` once more with its own keys.
   */
  accept(
    t: Tx,
    account: string,
    body: { attempt: string; address: string; token: string; account: string; keep: boolean },
    signed: OwnerSigned,
    device: string,
  ): string {
    const a = this.#open.get(account);
    if (a === undefined || a.device !== device || body.attempt !== a.id) {
      const row = attemptOf(t, body.attempt);
      throw refusal(endOf(row) ?? 'expired');
    }
    if (a.phase !== 'waiting' || a.yields) throw busy();
    const at = this.#p.clock.now();
    if (at >= a.endsAt) throw refusal('expired');
    if (body.account !== account || body.address !== a.address || body.token !== (a.stage?.token ?? '')) {
      // A signature for something else ends the sign-in, after this transaction.
      queueMicrotask(() => void this.#stop(a, 'denied'));
      throw new XinuError('approval_mismatch', 'the signature is for another sign-in');
    }
    if (isPaused(t)) throw new XinuError('paused', 'Xinu Bot is paused');
    if (linkOf(t, account).binding !== a.binding)
      throw new XinuError('superseded', 'the account is another one since');
    // The page belongs to the account no more: its rights, its place or the page itself changed while the sheet was open.
    if (this.#p.tabOf(a.card) !== a.tab || this.#p.siteOf(a.tab)?.account !== account)
      throw refusal('challenge_lost');
    this.#p
      .audit()
      .append(t, { kind: 'sign_in', body: { account, deviceId: device, origin: a.site.origin } });
    // The one time that its end moves.
    const endsAt = at + AFTER_RELEASE_MS;
    changeAttempt(t, a.id, { phase: 'released', endsAt, isToKeep: body.keep });
    openOf(t).afterCommit.push(() => {
      [a.phase, a.endsAt, a.signed] = ['released', endsAt, signed];
      a.keeps = body.keep ? { user: null } : null;
      this.#arm(a);
    });
    return a.id;
  }

  /** After that commit. Whoever asks a second time waits for the same work, and nothing is done twice. */
  async run(id: string): Promise<void> {
    const a = [...this.#open.values()].find((x) => x.id === id);
    if (a === undefined) return this.#keeping.get(id);
    if (a.phase === 'released' && a.work === null) {
      const { tab, site, address, document, dark } = a;
      void this.#work(a, () =>
        this.#p.fill.run({
          ...{ tab, site, address, document, dark, flow: null, release: () => this.#release(a) },
          halted: () => this.#halted(a),
          sending: () => {
            this.#sending(a);
          },
          over: (done) => {
            // A cover that finished after a stop may have put a document back. Hide it before Fill gives the tab back.
            if (a.phase === 'over' && tab.covered !== null) tab.covered = NO_PAGE;
            this.#over(a, done);
          },
        }),
      );
    }
    await a.work;
  }

  async #code(a: Attempt): Promise<void> {
    const { forCode } = a;
    if (forCode === null) throw busy();
    a.forCode = null;
    // Count the try before release. After an interruption we cannot tell whether the code was typed.
    a.codes += 1;
    this.#p.store().tx((t) => {
      changeAttempt(t, a.id, { codes: a.codes });
    });
    await this.#work(a, () => forCode.code(() => this.#release(a)));
  }

  /** Why nothing more may go into the page. Null: it may. */
  #halted(a: Attempt): SignInFailure | null {
    if (a.phase === 'over') return this.#outcomeOf(a.id);
    if (this.#p.clock.now() >= a.endsAt) return 'expired';
    if (this.#p.tabOf(a.card) !== a.tab) return 'challenge_lost';
    return this.#p.store().readTx((r) => {
      if (isPaused(r)) return 'cancelled';
      return bindingOf(r, a.account) === a.binding ? null : 'account_changed';
    });
  }
  /** Right before the call that types: until then a cancel is still one. */
  #sending(a: Attempt): void {
    const why = this.#halted(a);
    if (why !== null) throw refusal(why);
    this.#p.store().tx((t) => {
      changeAttempt(t, a.id, { phase: 'sent' });
      forgetTried(t, a.account);
    });
    a.phase = 'sent';
  }

  /** The one place of the daemon where a login comes out of the helper. */
  async #release(a: Attempt): Promise<Released | { refused: SignInFailure }> {
    const why = this.#halted(a);
    if (why !== null) return { refused: why };
    const { stage, signed } = a;
    if (stage === null || signed === null) return { refused: 'denied' };
    let fields;
    try {
      ({ fields } = await this.#helper().call('cred.release_for_fill', {
        ...{ stageId: stage.id, authority: signed },
      }));
    } catch (e) {
      const code = e instanceof XinuError ? e.code : '';
      if (code === 'not_found') return { refused: 'expired' };
      return { refused: code === 'host_locked' ? 'host_locked' : 'denied' };
    }
    const typed = fields.find(({ name }) => name === 'code')?.value;
    if (a.keeps !== null) a.keeps.user ??= fields.find(({ name }) => name === 'username')?.value ?? null;
    if (typed !== undefined) a.typed = this.#p.codes()?.mark(typed) ?? null;
    return this.#given(a, fields);
  }
  #given(
    a: Attempt,
    fields: readonly { name: LoginField; value: string }[],
  ): Released | { refused: SignInFailure } {
    const given = fields.map(({ name, value }) => ({ name, value: new TextEncoder().encode(value) }));
    const wipe = (): void => {
      for (const { value } of given) value.fill(0);
    };
    const late = this.#halted(a);
    if (late === null) return { fields: given, wipe };
    wipe();
    return { refused: late };
  }

  /** What came of the page, before anybody gets the tab back: written first, and then told. */
  #over(a: Attempt, done: Filled): void {
    if (a.phase === 'over' || a.phase === 'confirm' || 'code' in done) return;
    if ('flow' in done) a.flow = done.flow;
    if (done.result.ok) return this.#end(a, 'ok', 'seen' in done ? done.seen : null);
    const { reason } = done.result;
    if (reason !== 'to_confirm') return this.#end(a, reason);
    // Nothing of the login is left, and the page is the owner's. Their time stays the one that began with the release.
    this.#p.store().tx((t) => {
      changeAttempt(t, a.id, { phase: 'confirm' });
    });
    a.phase = 'confirm';
  }

  #work(a: Attempt, go: () => Promise<Filled>): Promise<void> {
    a.work = this.#worked(a, go)
      .catch((e: unknown) => {
        // What went wrong could name what was typed, so only its kind is written down.
        this.#p.log.error('credentials.fill', new Error(e instanceof XinuError ? e.code : 'failed'));
        this.#end(a, this.#halted(a) ?? 'expired');
      })
      .finally(() => (a.work = null));
    return a.work;
  }
  async #worked(a: Attempt, go: () => Promise<Filled>): Promise<void> {
    const done = await go();
    a.stage = null;
    if (!('code' in done)) {
      this.#over(a, done);
      await a.dropped;
      return;
    }
    if (a.phase !== 'over' && a.codes < MOST_CODES) {
      this.#p.store().tx((t) => {
        changeAttempt(t, a.id, { phase: 'code' });
      });
      a.phase = 'code';
      const code = await this.#sentCode(a);
      if (code !== null && !isEnded(a)) {
        a.codes += 1;
        this.#p.store().tx((t) => {
          changeAttempt(t, a.id, { codes: a.codes });
        });
        return this.#worked(a, () =>
          done.code(() => Promise.resolve(this.#given(a, [{ name: 'code', value: code }]))),
        );
      }
      // It may have ended while the message was looked for.
      if (!isEnded(a)) {
        a.forCode = done;
        return;
      }
    }
    // The site says itself that nobody is signed in: it wants a code that will not come.
    this.#end(a, 'unconfirmed');
    await done.giveUp();
  }

  /** From where the owner has signed that it may be read. Once: when that one does not work, they are asked. */
  async #sentCode(a: Attempt): Promise<string | null> {
    const codes = this.#p.codes();
    if (codes === null || a.hasLooked) return null;
    a.hasLooked = true;
    const until = Math.min(this.#p.clock.now() + LOOK_MS, a.endsAt - AFTER_RELEASE_MS + ANSWERED_MS);
    return codes.read({ signIn: a.id, account: a.account, until, isOver: () => this.#halted(a) !== null });
  }

  // Its one end.

  /** How it stands, for whoever asked, at the first answer and at every later one. */
  answer(id: string): FillAnswer {
    const row = this.#p.store().readTx((r) => attemptOf(r, id));
    if (row?.outcome === 'ok')
      return { ok: true, words: SIGNED_IN, ...(row.isToKeep ? { kept: this.#isKept(row) } : {}) };
    const waits = { code: 'needs_code', confirm: 'to_confirm' } as const;
    const phase = row?.phase ?? 'over';
    let why: SignInFailure = row?.outcome ?? 'unconfirmed';
    // One that is open and not here is of a process that is gone.
    if (row?.outcome === null && ![...this.#open.values()].some((a) => a.id === id))
      why = endedBy(phase, 'expired');
    else if (phase === 'code' || phase === 'confirm') why = waits[phase];
    const isSpent = why === 'unconfirmed' && row?.codes === MOST_CODES;
    return { ok: false, why, words: isSpent ? CODES_SPENT : wordsOf(why), next: nextOf(why) };
  }
  /** The same for a code that was sent before, by the stage that it was typed into. Null: it is still under way. */
  answerOf(stage: string, device: string): FillAnswer | null {
    const row = this.#p.store().readTx((r) => attemptOfStage(r, stage, device));
    if (row === null) return null;
    const a = this.#open.get(row.account);
    const isAtWork = a?.id === row.id && (a.work !== null || ['released', 'sent'].includes(a.phase));
    return isAtWork || this.#keeping.has(row.id) ? null : this.answer(row.id);
  }

  /** The owner closed the sheet. Under each name that a stage of this sign-in had. */
  async cancel(stage: string, device: string): Promise<void> {
    const a = this.#ofStage(stage, device);
    if (a.phase === 'sent')
      throw new XinuError('conflict', 'It was sent already. Look at the page.', { reason: 'sent' });
    await this.#stop(a, 'cancelled');
  }
  /**
   * The card of this tab has its end, and in the same transaction the sign-in gets its own. "Done" of the owner on a page
   * that asks for nothing is their word that it is them; no look of a run and no clock says that for them. What is given back
   * decides the card: whether this sign-in worked, or null when it has no say, as once its time is over.
   */
  cardEnded(t: Tx, { tab, end, by, seen }: CardEnd): boolean | null {
    for (const b of this.#beginning.values()) if (b.tab?.id === tab) b.halt ??= 'challenge_lost';
    const a = [...this.#open.values()].find((x) => x.tab.id === tab);
    if (a === undefined || a.phase === 'over' || by === 'code') return null;
    if (end === 'solved' && this.#p.clock.now() < a.endsAt) {
      const isTheirWord = by === 'owner' && a.phase === 'confirm';
      return this.#endIn(t, a, isTheirWord ? 'ok' : 'cancelled', { seen, hasCard: true }) === 'ok';
    }
    this.#endIn(t, a, end === 'lost' ? 'challenge_lost' : 'cancelled');
    return null;
  }
  /** Its device may do nothing more here. */
  deviceEnded(device: string): void {
    for (const b of this.#beginning.values()) if (b.device === device) b.halt ??= 'cancelled';
    for (const a of this.#open.values()) if (a.device === device) void this.#stop(a, 'cancelled');
  }
  /** Everything pauses, or the daemon stops. */
  async endAll(): Promise<void> {
    for (const b of this.#beginning.values()) b.halt ??= 'cancelled';
    await Promise.all([...this.#open.values()].map((a) => this.#stop(a, 'cancelled')));
    await Promise.all(this.#keeping.values());
  }
  #ofStage(stage: string, device: string): Attempt {
    const row = this.#p.store().readTx((r) => attemptOfStage(r, stage, device));
    const a = row === null ? undefined : this.#open.get(row.account);
    if (a !== undefined && a.id === row?.id) return a;
    throw gone(endOf(row) ?? 'expired');
  }

  /** Somebody wants it to end, and it does. What was sent cannot be taken back, so then nobody knows how it went. */
  async #stop(a: Attempt, why: SignInFailure): Promise<void> {
    this.#end(a, why);
    await a.dropped;
  }
  #end(a: Attempt, outcome: Outcome, seen: Seen | null = null): void {
    if (a.phase === 'over') return;
    this.#p.store().tx((t) => this.#endIn(t, a, outcome, { seen }));
  }
  /**
   * The one place where an attempt ends. Written once: what comes later finds the end that is there. It is `ok` only in its time
   * and for the account that it began with, and then the account, its link and the card say so from the same transaction on.
   * `hasCard`: whoever calls settles that. Gives the outcome that is written.
   */
  #endIn(
    t: Tx,
    a: Attempt,
    wanted: Outcome,
    { seen = null, hasCard = false }: { seen?: Seen | null; hasCard?: boolean } = {},
  ): Outcome | null {
    const now = this.#p.clock.now();
    if (attemptOf(t, a.id)?.outcome !== null) return null;
    const binding = wanted === 'ok' && now < a.endsAt ? this.#noted(t, a, seen) : null;
    const isOk = binding !== null;
    const outcome = endAttempt(t, a.id, wanted === 'ok' && !isOk ? 'unconfirmed' : wanted, now);
    if (isOk && !hasCard) this.#p.signedIn(t, a.tab);
    if (outcome === 'rejected' && bindingOf(t, a.account) === a.binding) this.#p.refused(t, a.account);
    openOf(t).afterCommit.push(() => {
      const { forCode, phase, work, typed } = a;
      this.#leave(a, outcome === 'ok' ? binding : null);
      if (outcome === 'ok' && typed !== null) this.#learn(a, typed);
      // Whoever is at work in the page sees it at its next step, and gives the tab back.
      if (work === null && ['waiting', 'released'].includes(phase)) this.#p.lighten(a.tab, a.dark);
      if (forCode !== null) a.dropped = Promise.all([a.dropped, this.#giveUp(forCode)]).then(() => undefined);
      // The page is the owner's again, and what they type there is not for the bot (R-618).
      if (!isOk && a.tab.covered !== null) a.tab.covered = NO_PAGE;
    });
    return outcome;
  }
  /** Nobody waits for it: at the most a card comes later. */
  #learn({ id, account }: Attempt, typed: string): void {
    void this.#p
      .codes()
      ?.find({ signIn: id, account, typed })
      .catch((e: unknown) => {
        this.#p.log.error('credentials.codes', new Error(e instanceof XinuError ? e.code : 'failed'));
      });
  }
  /**
   * Who was seen is noted for the account that it began with, and with them how to sign in there. Gives the binding that
   * the account has by that. Null: nothing was noted.
   */
  #noted(t: Tx, a: Attempt, seen: Seen | null): number | null {
    if (seen?.account !== a.account || seen.binding !== a.binding) return null;
    const binding = this.#p.claim(t, seen)?.to;
    if (binding === undefined) return null;
    return writeLink(t, a.account, { loginUrl: a.address, flow: a.flow, binding }) ? binding : null;
  }
  #isKept({ id, account }: AttemptRow): boolean {
    return this.#p.store().readTx((r) => this.#p.vault()?.isKept(r, { attempt: id, account }) ?? false);
  }
  /**
   * The login that has just worked goes from the memory of the helper into the vault, sealed there (L52a, rule 12). Only
   * after the sign-in is written down: when this fails the owner is signed in all the same, and hears that it was not kept.
   */
  async #keep(a: Attempt, user: string | null, binding: number): Promise<void> {
    const [vault, [stageId]] = [this.#p.vault(), a.stages];
    if (vault === null || stageId === undefined) return;
    const from = { account: a.account, user };
    try {
      const known = this.#p.store().readTx((r) => vault.known(r, from));
      if (known === null) return;
      const item = vault.newItem();
      const sealed = await this.#helper().call('cred.stage_keep', { stageId, op: a.id, item, ...known });
      const made = { ...from, binding, attempt: a.id, device: a.device, known, sealed };
      this.#p.store().tx((t) => {
        vault.keep(t, made);
      });
    } catch (e) {
      this.#p.log.error('credentials.keep', new Error(e instanceof XinuError ? e.code : 'failed'));
    }
  }
  async #giveUp(waiting: NonNullable<Attempt['forCode']>): Promise<void> {
    await waiting.giveUp().catch((e: unknown) => {
      this.#p.log.error('credentials.give_up', e);
    });
  }
  /** `binding`: of the account, when the sign-in worked. Only then its login may be kept. */
  #leave(a: Attempt, binding: number | null = null): void {
    const { id, keeps } = a;
    a.phase = 'over';
    a.timer.cancel();
    if (this.#open.get(a.account) === a) this.#open.delete(a.account);
    [a.stage, a.signed, a.forCode, a.keeps] = [null, null, null, null];
    if (keeps === null || binding === null) {
      a.dropped = this.#drop(a.stages);
      return;
    }
    // The helper holds the login until it is written.
    const kept = this.#keep(a, keeps.user, binding).finally(() => this.#keeping.delete(id));
    this.#keeping.set(id, kept);
    a.dropped = kept.then(() => this.#drop(a.stages));
  }
  /** Each of them ends by itself as well. */
  async #drop(stages: readonly string[]): Promise<void> {
    const drop = (stageId: string): unknown =>
      this.#p
        .helper()
        ?.call('cred.stage_drop', { stageId })
        .catch(() => undefined);
    await Promise.all(stages.map(drop));
  }
  #arm(a: Attempt): void {
    a.timer.cancel();
    const left = Math.max(0, a.endsAt - this.#p.clock.now());
    a.timer = this.#p.clock.setTimer(left, () => void this.#stop(a, 'expired'));
  }
  #outcomeOf(id: string): SignInFailure {
    const row = this.#p.store().readTx((r) => attemptOf(r, id));
    return endOf(row) ?? 'expired';
  }

  #helper(): Pick<Helper, 'call'> {
    const helper = this.#p.helper();
    if (helper === null) throw new XinuError('unsupported', 'this needs Xinu Host');
    return helper;
  }
}

function bindingOf(r: Reader, account: string): number | null {
  try {
    return linkOf(r, account).binding;
  } catch {
    return null;
  }
}
/** Its owner has signed, or a field is on its way: no other device takes its place now. */
const isTaken = (a: Attempt): boolean =>
  !['waiting', 'confirm'].includes(a.phase) || a.stage?.isBusy === true;
const isEnded = (a: Attempt): boolean => a.phase === 'over';
/** Why it ended, when that was not well. */
const endOf = (row: AttemptRow | null): SignInFailure | null =>
  row === null || row.outcome === null || row.outcome === 'ok' ? null : row.outcome;
const busy = (): XinuError =>
  new XinuError('conflict', 'A sign-in to this site is under way.', { reason: 'under_way' });
const saying = (reason: SignInFailure) => ({ reason, next: nextOf(reason) });
const refusal = (why: SignInFailure): XinuError => new XinuError('conflict', wordsOf(why), saying(why));
const gone = (why: SignInFailure): XinuError => new XinuError('not_found', wordsOf(why), saying(why));
