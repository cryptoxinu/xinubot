import { randomUUID } from 'node:crypto';
import type { FillAnswer, HelperParams, OwnerSigned, StageAnswer, StageFieldAnswer } from '@xinu/proto';
import type { LoginField } from '../browser/page/login.ts';
import type { Site } from '../browser/sites.ts';
import type { OpenTab } from '../browser/tabs.ts';
import type { ChallengeEnd, SignInFailure } from '../browser/types.ts';
import { type Reader, isPaused } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Helper } from '../helper/client.ts';
import type { Logger } from '../log.ts';
import type { AuditSink, Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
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
  endLeft,
  insertAttempt,
  lastAttempt,
} from './rows.ts';
import { SIGNED_IN, wordsOf } from './words.ts';

/** So long the owner has from the tap to their signature, and the helper holds a stage. */
const STAGE_MS = 120_000;
/** So long the sign-in has from the release of the login, whatever the site asks for. The helper counts the same. */
const AFTER_RELEASE_MS = 300_000;
/** The helper gives out no more for one signature. */
const MOST_CODES = 3;
const MOST_BYTES = 1024;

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
  /** Why it has to end, as soon as it can. */
  halt: SignInFailure | null;
  /** The one that takes fields now, and the names of all there were. */
  stage: Stage | null;
  stages: string[];
  codes: number;
  /** A stage for a code is on its way. */
  isStaging: boolean;
  /** The signature that released the login. The code of the same sign-in goes with it. */
  signed: OwnerSigned | null;
  forCode: Extract<Filled, { code: unknown }> | null;
  flow: FlowStep[];
  /** While code is at work in the page. */
  work: Promise<void> | null;
  timer: { cancel(): void };
  /** The helper has let go of all its stages. */
  dropped: Promise<void>;
}

export interface SignInsParts {
  clock: Clock;
  log: Logger;
  store(): Store;
  helper(): Pick<Helper, 'call'> | null;
  audit(): AuditSink;
  fill: Pick<Fill, 'open' | 'again' | 'run'>;
  /** The tab that this card is about, while it waits. */
  tabOf(card: string): OpenTab | null;
  siteOf(tab: OpenTab): Site | null;
  lighten(tab: OpenTab, dark: Dark): void;
  /** The card is answered, and the run goes on. */
  signedIn(tab: OpenTab): void;
}

/**
 * The owner signs in with a login of their device: the tab goes dark, the login goes from the device into the memory of
 * the helper, and their signature sends it into that one page (R-490, R-619). A value passes through here as bytes of one
 * request and is held by nothing.
 *
 * One sign-in is one attempt with one row, which is written before anything happens. Whoever wants to stop it says why, and
 * the attempt asks for that after every wait and right before a value goes into the page.
 */
export class SignIns {
  readonly #p: SignInsParts;
  readonly #open = new Map<string, Attempt>();
  /** Those that are about to begin, by the account. */
  readonly #beginning = new Map<
    string,
    { tab: OpenTab | null; device: string; halt: SignInFailure | null }
  >();

  constructor(p: SignInsParts) {
    this.#p = p;
  }

  /** At the start, before anybody asks: what the last process had under way is over. */
  static sweep(store: Store, clock: Clock): void {
    store.tx((t) => {
      endLeft(t, clock.now());
    });
  }

  // The stage.

  async begin(account: string, card: string, from: From, device: string): Promise<StageAnswer> {
    if (from === 'code') return this.#forCode(account, card, device);
    if (this.#beginning.has(account)) throw busy();
    const mine = { tab: null as OpenTab | null, device, halt: null as SignInFailure | null };
    this.#beginning.set(account, mine);
    try {
      return await this.#begin(account, card, from, mine);
    } finally {
      this.#beginning.delete(account);
    }
  }

  async #begin(
    account: string,
    card: string,
    from: From,
    mine: { tab: OpenTab | null; device: string; halt: SignInFailure | null },
  ): Promise<StageAnswer> {
    const { clock } = this.#p;
    const { device } = mine;
    const link = this.#p.store().readTx((r) => {
      if (isPaused(r)) throw new XinuError('paused', 'Xinu Bot is paused');
      return linkOf(r, account);
    });
    // The new request is looked at whole before the one that is there is let go.
    const old = this.#open.get(account);
    if (old !== undefined && !['waiting', 'confirm'].includes(old.phase)) throw busy();
    const isDark = old?.phase === 'waiting';
    const tab = this.#p.tabOf(card);
    const site = tab === null ? null : this.#p.siteOf(tab);
    const isTheirs = tab?.hold === 'owner_sign_in' || (isDark && tab === old.tab);
    if (tab === null || !isTheirs || site?.account !== account) throw refusal('challenge_lost');
    mine.tab = tab;
    const { fill } = this.#p;
    const seen = await (isDark ? fill.again(tab, site) : fill.open(tab, site));
    if ('why' in seen) throw refusal(seen.why);
    const close = (): void => {
      if (!isDark) (seen as Opened).close();
    };
    const id = randomUUID();
    const { address, document, fields } = seen;
    let stage: Stage;
    try {
      this.#mayBegin(mine, card, old);
      stage = await this.#stage({ id, account, device, site, address }, from, fields);
    } catch (e) {
      close();
      throw e;
    }
    const a: Attempt = {
      ...{ id, account, card, device, tab, site, address, document, binding: link.binding, stage },
      dark: isDark ? old.dark : (seen as Opened).dark,
      ...{ phase: 'waiting', endsAt: clock.now() + STAGE_MS, halt: null, stages: [stage.id], codes: 0 },
      ...{ isStaging: false, signed: null, forCode: null, flow: [], work: null },
      ...{ timer: { cancel: () => undefined }, dropped: Promise.resolve() },
    };
    try {
      this.#mayBegin(mine, card, old);
      this.#p.store().tx((t) => {
        const wasOpen = old?.device === device ? 'cancelled' : 'replaced';
        if (old !== undefined)
          endAttempt(t, old.id, old.phase === 'waiting' ? wasOpen : 'unconfirmed', clock.now());
        const { endsAt } = a;
        const [run, lease] = [tab.runId, tab.id];
        const row = { id, account, card, device, run, lease, document, binding: link.binding, endsAt };
        insertAttempt(t, { ...row, stage: stage.id }, clock.now());
      });
    } catch (e) {
      // The helper has let the older stage go for this one, so nothing is left to go on with.
      void this.#drop([stage.id]);
      if (old !== undefined && isDark) await this.#stop(old, 'cancelled');
      close();
      throw e;
    }
    if (old !== undefined) this.#leave(old);
    this.#open.set(account, a);
    this.#arm(a);
    return this.#told(a, stage, address !== link.loginUrl);
  }
  /** Asked after each wait: the pause, a revoked device and the end of the card can have come meanwhile. */
  #mayBegin(
    { halt, tab }: { halt: SignInFailure | null; tab: OpenTab | null },
    card: string,
    old: Attempt | undefined,
  ): void {
    if (halt !== null) throw refusal(halt);
    if (this.#p.tabOf(card) !== tab || tab?.hold !== 'fill') throw refusal('challenge_lost');
    if (old !== undefined && !['waiting', 'confirm'].includes(old.phase) && old.phase !== 'over')
      throw busy();
  }

  async #forCode(account: string, card: string, device: string): Promise<StageAnswer> {
    const a = this.#open.get(account);
    const waits = (): boolean => a?.phase === 'code' && a.work === null;
    if (a === undefined || !waits() || a.card !== card || a.device !== device)
      throw new XinuError('conflict', 'the site waits for no code', { reason: 'no_code' });
    if (a.isStaging) throw busy();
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
    return { stageId: id, attempt: a.id, address: a.address, isNew, fields, until };
  }

  /**
   * One field. The last one brings the token to sign, or, for a code, what came of it. `named` is called before a code goes
   * anywhere, so that whoever asks again can be told how it went.
   */
  async put(
    stage: string,
    name: string,
    value: string,
    device: string,
    named?: (account: string) => void,
  ): Promise<StageFieldAnswer> {
    const a = this.#ofStage(stage, device);
    const s = a.stage;
    if (s?.id !== stage) throw gone('expired');
    if (a.work !== null || s.isBusy) throw busy();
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
    named?.(a.account);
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
      throw new XinuError('conflict', wordsOf('expired'), { reason: endOf(row) ?? 'expired' });
    }
    if (a.phase !== 'waiting' || a.halt !== null) throw busy();
    if (body.account !== account || body.address !== a.address || body.token !== (a.stage?.token ?? '')) {
      // A signature for something else ends the sign-in, after this transaction.
      queueMicrotask(() => void this.#stop(a, 'denied'));
      throw new XinuError('approval_mismatch', 'the signature is for another sign-in');
    }
    if (isPaused(t)) throw new XinuError('paused', 'Xinu Bot is paused');
    if (linkOf(t, account).binding !== a.binding)
      throw new XinuError('superseded', 'the account is another one since');
    const at = this.#p.clock.now();
    this.#p
      .audit()
      .append(t, { kind: 'sign_in', body: { account, deviceId: device, origin: a.site.origin } });
    // The one time that its end moves.
    changeAttempt(t, a.id, { phase: 'released', endsAt: at + AFTER_RELEASE_MS, isToKeep: body.keep });
    a.signed = signed;
    return a.id;
  }

  /** After that commit. Whoever asks a second time waits for the same work, and nothing is done twice. */
  async run(id: string): Promise<void> {
    const a = [...this.#open.values()].find((x) => x.id === id);
    if (a === undefined) return;
    if (a.phase === 'waiting' && a.work === null) {
      [a.phase, a.endsAt] = ['released', this.#p.clock.now() + AFTER_RELEASE_MS];
      this.#arm(a);
      const { tab, site, address, document, dark } = a;
      void this.#work(a, () =>
        this.#p.fill.run({
          ...{ tab, site, address, document, dark, flow: null, release: () => this.#release(a) },
          halted: () => this.#halted(a),
          sending: () => {
            this.#sending(a);
          },
          over: (done) => {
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
    a.codes += 1;
    this.#p.store().tx((t) => {
      changeAttempt(t, a.id, { codes: a.codes });
    });
    await this.#work(a, () => forCode.code(() => this.#release(a)));
  }

  /** Why nothing more may go into the page. Null: it may. */
  #halted(a: Attempt): SignInFailure | null {
    if (a.halt !== null) return a.halt;
    if (a.phase === 'over') return this.#outcomeOf(a.id);
    if (this.#p.clock.now() >= a.endsAt) return 'expired';
    if (this.#p.tabOf(a.card) !== a.tab) return 'challenge_lost';
    return this.#p.store().readTx((r) => {
      if (isPaused(r)) return 'cancelled';
      return bindingOf(r, a.account) === a.binding ? null : 'account_changed';
    });
  }
  #sending(a: Attempt): void {
    const why = this.#halted(a);
    if (why !== null) throw refusal(why);
    this.#p.store().tx((t) => {
      changeAttempt(t, a.id, { phase: 'sent' });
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
    if (a.phase === 'over' || 'code' in done) return;
    if ('flow' in done) a.flow = done.flow;
    if (done.result.ok) return this.#end(a, 'ok');
    const { reason } = done.result;
    if (reason !== 'to_confirm') return this.#end(a, reason);
    // Nothing of the login is left, and the page is the owner's. The time of the card counts from here on.
    a.timer.cancel();
    a.phase = 'confirm';
    this.#p.store().tx((t) => {
      changeAttempt(t, a.id, { phase: 'confirm' });
    });
    if (a.halt !== null) this.#end(a, 'unconfirmed');
  }

  #work(a: Attempt, go: () => Promise<Filled>): Promise<void> {
    a.work = this.#worked(a, go)
      .catch((e: unknown) => {
        // What went wrong could name what was typed, so only its kind is written down.
        this.#p.log.error('credentials.fill', new Error(e instanceof XinuError ? e.code : 'failed'));
        this.#end(a, a.phase === 'sent' ? 'unconfirmed' : (a.halt ?? 'expired'));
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
      // Phone, card and run read the same row: the card is answered only when that says so.
      if (done.result.ok && this.answer(a.id).ok) this.#p.signedIn(a.tab);
      return;
    }
    const isSpent = a.codes >= MOST_CODES;
    if (a.phase !== 'over' && a.halt === null && !isSpent) {
      this.#p.store().tx((t) => {
        changeAttempt(t, a.id, { phase: 'code' });
      });
      [a.phase, a.forCode] = ['code', done];
      return;
    }
    // The site says itself that nobody is signed in: it wants a code that will not come.
    this.#end(a, a.halt ?? 'codes_spent');
    await done.giveUp();
  }

  // Its one end.

  /** How it stands, for whoever asked, at the first answer and at every later one. */
  answer(id: string): FillAnswer {
    const row = this.#p.store().readTx((r) => attemptOf(r, id));
    if (row?.outcome === 'ok')
      // The vault takes logins in from L82a on. Until then the sheet hears that this one was not kept.
      return { ok: true, words: SIGNED_IN, ...(row.isToKeep ? { kept: false } : {}) };
    const waits = { code: 'needs_code', confirm: 'to_confirm' } as const;
    const phase = row?.phase;
    const why = phase === 'code' || phase === 'confirm' ? waits[phase] : (row?.outcome ?? 'unconfirmed');
    return { ok: false, why, words: wordsOf(why) };
  }
  /** The same for a code that was sent before. Null: it is still under way, or nobody knows of one. */
  answerFor(account: string, device: string): FillAnswer | null {
    const row = this.#p.store().readTx((r) => lastAttempt(r, account, device));
    if (row === null || ['waiting', 'released', 'sent'].includes(row.phase)) return null;
    return this.#open.get(account)?.work == null ? this.answer(row.id) : null;
  }

  /** The owner closed the sheet. Under each name that a stage of this sign-in had. */
  async cancel(stage: string, device: string): Promise<void> {
    const a = this.#ofStage(stage, device);
    if (a.phase === 'sent')
      throw new XinuError('conflict', 'It was sent already. Look at the page.', { reason: 'sent' });
    await this.#stop(a, 'cancelled');
  }
  /** The card of this tab has its end, by the owner, by time or because the page is gone. */
  cardEnded(tab: string, end: ChallengeEnd): void {
    for (const b of this.#beginning.values()) if (b.tab?.id === tab) b.halt ??= 'challenge_lost';
    const a = [...this.#open.values()].find((x) => x.tab.id === tab);
    if (a === undefined) return;
    if (end !== 'solved') void this.#stop(a, end === 'lost' ? 'challenge_lost' : 'cancelled');
    // "Done" on the card, and the site asks for nothing: the owner has seen the page and says that it is them.
    else if (a.phase === 'confirm') this.#end(a, 'ok');
  }
  /** Its device may do nothing more here. */
  deviceEnded(device: string): void {
    for (const b of this.#beginning.values()) if (b.device === device) b.halt ??= 'cancelled';
    for (const a of this.#open.values()) if (a.device === device) void this.#stop(a, 'cancelled');
  }
  /** Everything pauses. */
  async endAll(): Promise<void> {
    for (const b of this.#beginning.values()) b.halt ??= 'cancelled';
    await Promise.all([...this.#open.values()].map((a) => this.#stop(a, 'cancelled')));
  }
  /** The daemon stops: nobody will hear what the site says to what was sent. */
  async stop(): Promise<void> {
    const sent = [...this.#open.values()].filter((a) => a.phase === 'sent');
    await this.endAll();
    for (const a of sent) this.#end(a, 'unconfirmed');
  }

  #ofStage(stage: string, device: string): Attempt {
    const row = this.#p.store().readTx((r) => attemptOfStage(r, stage, device));
    const a = row === null ? undefined : this.#open.get(row.account);
    if (a !== undefined && a.id === row?.id) return a;
    throw gone(endOf(row) ?? 'expired');
  }

  /** Somebody wants it to end. What was sent cannot be taken back: then the page says how it went. */
  async #stop(a: Attempt, why: SignInFailure): Promise<void> {
    if (a.phase === 'over') return;
    a.halt ??= why;
    if (a.phase === 'sent') return;
    const { forCode, phase, work } = a;
    this.#end(a, phase === 'confirm' ? 'unconfirmed' : why);
    // Whoever is at work in the page sees it at its next step, and gives the tab back.
    if (work === null && phase === 'waiting') this.#p.lighten(a.tab, a.dark);
    await a.dropped;
    if (work !== null) return;
    await forCode?.giveUp().catch((e: unknown) => {
      this.#p.log.error('credentials.give_up', e);
    });
  }
  /** Written once. What comes later finds the end that is there. */
  #end(a: Attempt, outcome: Outcome): void {
    if (a.phase === 'over') return;
    this.#p.store().tx((t) => {
      if (endAttempt(t, a.id, outcome, this.#p.clock.now()) && outcome === 'ok')
        writeLink(t, a.account, { loginUrl: a.address, flow: a.flow, binding: a.binding });
    });
    this.#leave(a);
  }
  #leave(a: Attempt): void {
    a.phase = 'over';
    a.timer.cancel();
    if (this.#open.get(a.account) === a) this.#open.delete(a.account);
    [a.stage, a.signed, a.forCode] = [null, null, null];
    a.dropped = this.#drop(a.stages);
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
/** Why it ended, when that was not well. */
const endOf = (row: AttemptRow | null): SignInFailure | null =>
  row === null || row.outcome === null || row.outcome === 'ok' ? null : row.outcome;
const busy = (): XinuError => new XinuError('conflict', 'a sign-in to this site is under way');
const refusal = (why: SignInFailure): XinuError => new XinuError('conflict', wordsOf(why), { reason: why });
const gone = (why: SignInFailure): XinuError => new XinuError('not_found', wordsOf(why), { reason: why });
