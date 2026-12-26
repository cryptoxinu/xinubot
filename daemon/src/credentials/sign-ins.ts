import { randomUUID } from 'node:crypto';
import type { FillAnswer, HelperParams, OwnerSigned, StageAnswer, StageFieldAnswer } from '@xinu/proto';
import type { LoginField } from '../browser/page/login.ts';
import type { Site } from '../browser/sites.ts';
import type { OpenTab } from '../browser/tabs.ts';
import type { SignInFailure } from '../browser/types.ts';
import { isPaused } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Helper } from '../helper/client.ts';
import type { Logger } from '../log.ts';
import type { AuditSink, Clock } from '../ports.ts';
import type { Store } from '../store/index.ts';
import type { Dark, Fill, Filled, Released } from './fill.ts';
import { linkOf, writeLink } from './link.ts';
import { SIGNED_IN, wordsOf } from './words.ts';

/** So long the helper holds a stage. */
const STAGE_MS = 120_000;
/** So long a page waits for its code. */
const CODE_MS = 300_000;
const MOST_BYTES = 1024;

type From = HelperParams['cred.stage_begin']['from'];
/** One sign-in of the owner's with a login on their device, from the tap on the card to its end. */
interface Attempt {
  readonly id: string;
  readonly account: string;
  readonly card: string;
  readonly device: string;
  readonly tab: OpenTab;
  readonly site: Site;
  readonly address: string;
  readonly binding: number;
  readonly dark: Dark;
  /** `typing`: the owner has the sheet. `code`: the site waits for one. */
  state: 'typing' | 'filling' | 'code';
  stage: { id: string; fields: LoginField[]; got: Set<string>; token: string | null } | null;
  /** The signature that released the login. The code of the same sign-in goes with it. */
  signed: OwnerSigned | null;
  forCode: Extract<Filled, { code: unknown }> | null;
  timer: { cancel(): void };
}

export interface SignInsParts {
  clock: Clock;
  log: Logger;
  store(): Store;
  helper(): Pick<Helper, 'call'> | null;
  audit(): AuditSink;
  fill: Pick<Fill, 'open' | 'run'>;
  /** The tab that this card is about, while it waits. */
  tabOf(card: string): OpenTab | null;
  siteOf(tab: OpenTab): Site | null;
  lighten(tab: OpenTab, dark: Dark): void;
}

/**
 * The owner signs in with a login of their device: the tab goes dark, the login goes from the device into the memory of
 * the helper, and their signature sends it into that one page (R-490, R-619). A value passes through here as bytes of one
 * request and is held by nothing.
 */
export class SignIns {
  readonly #p: SignInsParts;
  readonly #open = new Map<string, Attempt>();
  /** Accounts for which one is about to begin. */
  readonly #beginning = new Set<string>();

  constructor(p: SignInsParts) {
    this.#p = p;
  }

  async begin(account: string, card: string, from: From, device: string): Promise<StageAnswer> {
    if (from === 'code') return this.#forCode(account, card, device);
    if (this.#beginning.has(account)) throw busy();
    this.#beginning.add(account);
    try {
      const old = this.#open.get(account);
      if (old !== undefined && old.state !== 'typing') throw busy();
      if (old !== undefined) await this.#end(old);
      return await this.#begin(account, card, from, device);
    } finally {
      this.#beginning.delete(account);
    }
  }

  async #begin(account: string, card: string, from: From, device: string): Promise<StageAnswer> {
    const { store, clock, fill } = this.#p;
    const link = store().readTx((r) => {
      if (isPaused(r)) throw new XinuError('paused', 'Xinu Bot is paused');
      return linkOf(r, account);
    });
    const tab = this.#p.tabOf(card);
    const site = tab === null ? null : this.#p.siteOf(tab);
    if (tab?.hold !== 'owner_sign_in' || site?.account !== account)
      throw new XinuError('conflict', wordsOf('challenge_lost'), { reason: 'challenge_lost' });
    const opened = await fill.open(tab, site);
    if ('why' in opened) throw refusal(opened.why);
    const { address, dark, close } = opened;
    const a: Attempt = {
      ...{ id: randomUUID(), account, card, device, tab, site, address, dark, binding: link.binding },
      ...{ state: 'typing', stage: null, signed: null, forCode: null, timer: { cancel: () => undefined } },
    };
    try {
      a.stage = await this.#stage(a, from, ['username', 'password']);
    } catch (e) {
      close();
      throw e;
    }
    this.#open.set(account, a);
    a.timer = clock.setTimer(STAGE_MS, () => void this.#end(a));
    return this.#told(a, a.stage, address !== link.loginUrl);
  }

  async #forCode(account: string, card: string, device: string): Promise<StageAnswer> {
    const a = this.#open.get(account);
    if (a?.state !== 'code' || a.card !== card || a.device !== device)
      throw new XinuError('conflict', 'the site waits for no code', { reason: 'no_code' });
    a.stage = await this.#stage(a, 'code', ['code']);
    return this.#told(a, a.stage, false);
  }

  async #stage(a: Attempt, from: From, fields: LoginField[]): Promise<NonNullable<Attempt['stage']>> {
    const { stageId } = await this.#helper().call('cred.stage_begin', {
      ...{ deviceId: a.device, account: a.account, space: a.site.space, address: a.address },
      ...{ attempt: a.id, from, fields },
    });
    return { id: stageId, fields, got: new Set(), token: null };
  }
  #told(a: Attempt, stage: NonNullable<Attempt['stage']>, isNew: boolean): StageAnswer {
    return {
      ...{ stageId: stage.id, attempt: a.id, address: a.address, isNew, fields: stage.fields },
      until: this.#p.clock.now() + STAGE_MS,
    };
  }

  /** One field. The last one brings the token to sign, or, for a code, what came of it. */
  async put(stage: string, name: string, value: string, device: string): Promise<StageFieldAnswer> {
    const a = this.#ofStage(stage, device);
    const s = a.stage;
    const field = s?.fields.find((f) => f === name);
    if (s === null || field === undefined || s.token !== null || a.state === 'filling')
      throw new XinuError('invalid_argument', 'this sign-in does not take that field');
    if (value === '' || Buffer.byteLength(value) > MOST_BYTES)
      throw new XinuError('invalid_argument', 'a field has 1 to 1024 bytes');
    try {
      await this.#helper().call('cred.stage_put', { stageId: stage, field, value });
      s.got.add(field);
      if (s.got.size < s.fields.length) return {};
      s.token = (await this.#helper().call('cred.stage_seal', { stageId: stage })).token;
    } catch (e) {
      // The page still waits for its code, and the owner types it once more.
      if (a.state === 'code') a.stage = null;
      else await this.#end(a);
      throw new XinuError(e instanceof XinuError ? e.code : 'tool_failed', 'the field was not taken');
    }
    return a.state === 'code' ? { result: await this.#code(a) } : { token: s.token };
  }

  /** `body` was checked by the gateway; the helper checks `signed` once more with its own keys. */
  async fill(
    account: string,
    body: { attempt: string; address: string; token: string; account: string; keep: boolean },
    signed: OwnerSigned,
    device: string,
  ): Promise<FillAnswer> {
    const a = this.#open.get(account);
    if (a === undefined || a.device !== device || body.attempt !== a.id)
      throw new XinuError('conflict', wordsOf('expired'), { reason: 'expired' });
    if (body.account !== account || body.address !== a.address || body.token !== (a.stage?.token ?? ''))
      throw new XinuError('approval_mismatch', 'the signature is for another sign-in');
    if (a.state !== 'typing') throw busy();
    const { store, audit, fill } = this.#p;
    store().tx((t) => {
      if (isPaused(t)) throw new XinuError('paused', 'Xinu Bot is paused');
      if (linkOf(t, account).binding !== a.binding)
        throw new XinuError('superseded', 'the account is another one since');
      audit().append(t, { kind: 'sign_in', body: { account, deviceId: device, origin: a.site.origin } });
    });
    a.timer.cancel();
    [a.state, a.signed] = ['filling', signed];
    const { tab, site, address, dark } = a;
    const order = { tab, site, address, dark, flow: null, release: () => this.#release(a) };
    return this.#settle(a, () => fill.run(order), body.keep);
  }

  #code(a: Attempt): Promise<FillAnswer> {
    const { forCode } = a;
    if (forCode === null) throw busy();
    a.timer.cancel();
    [a.state, a.forCode] = ['filling', null];
    return this.#settle(a, () => forCode.code(() => this.#release(a)), false);
  }

  /** The one place of the daemon where a login comes out of the helper. */
  async #release(a: Attempt): Promise<Released | { refused: SignInFailure }> {
    const { stage, signed } = a;
    if (stage === null || signed === null) return { refused: 'denied' };
    try {
      const { fields } = await this.#helper().call('cred.release_for_fill', {
        ...{ stageId: stage.id, authority: signed },
      });
      const given = fields.map(({ name, value }) => ({
        ...{ name: name as LoginField, value: new TextEncoder().encode(value) },
      }));
      return {
        fields: given,
        wipe: () => {
          for (const { value } of given) value.fill(0);
        },
      };
    } catch (e) {
      const code = e instanceof XinuError ? e.code : '';
      if (code === 'not_found') return { refused: 'expired' };
      return { refused: code === 'host_locked' ? 'host_locked' : 'denied' };
    }
  }

  async #settle(a: Attempt, work: () => Promise<Filled>, wantsToKeep: boolean): Promise<FillAnswer> {
    let done: Filled;
    try {
      done = await work();
    } catch (e) {
      // `Fill` has given the tab back.
      await this.#forget(a);
      throw e;
    }
    if ('code' in done) {
      [a.state, a.forCode, a.stage] = ['code', done, null];
      a.timer = this.#p.clock.setTimer(CODE_MS, () => void this.#end(a));
      return { ok: false, why: 'needs_code', words: wordsOf('needs_code') };
    }
    await this.#forget(a);
    if (!done.result.ok) return { ok: false, why: done.result.reason, words: wordsOf(done.result.reason) };
    if ('flow' in done) {
      const { flow } = done;
      this.#p.store().tx((t) => {
        writeLink(t, a.account, a.address, flow);
      });
    }
    // The vault takes logins in from L82a on. Until then the sheet hears that this one was not kept.
    return { ok: true, words: SIGNED_IN, ...(wantsToKeep ? { kept: false } : {}) };
  }

  /** The owner closed the sheet. */
  async cancel(stage: string, device: string): Promise<void> {
    await this.#end(this.#ofStage(stage, device));
  }

  #ofStage(stage: string, device: string): Attempt {
    const a = [...this.#open.values()].find((x) => x.stage?.id === stage && x.device === device);
    if (a === undefined) throw new XinuError('not_found', wordsOf('expired'), { reason: 'expired' });
    return a;
  }

  /** Nothing came of it: the tab is the owner's again. One that is being typed ends by itself. */
  async #end(a: Attempt): Promise<void> {
    if (a.state === 'filling' || this.#open.get(a.account) !== a) return;
    const { forCode } = a;
    const wasTyping = a.state === 'typing';
    a.state = 'filling';
    if (wasTyping) this.#p.lighten(a.tab, a.dark);
    await this.#forget(a);
    await forCode?.giveUp().catch((e: unknown) => this.#p.log.error('credentials.give_up', e));
  }
  async #forget(a: Attempt): Promise<void> {
    a.timer.cancel();
    if (this.#open.get(a.account) === a) this.#open.delete(a.account);
    const { stage } = a;
    [a.stage, a.signed] = [null, null];
    // It ends by itself as well.
    if (stage !== null)
      await this.#p
        .helper()
        ?.call('cred.stage_drop', { stageId: stage.id })
        .catch(() => undefined);
  }
  /** At a stop, and when everything pauses. */
  async endAll(): Promise<void> {
    await Promise.all([...this.#open.values()].map((a) => this.#end(a)));
  }

  #helper(): Pick<Helper, 'call'> {
    const helper = this.#p.helper();
    if (helper === null) throw new XinuError('unsupported', 'this needs Xinu Host');
    return helper;
  }
}

const busy = (): XinuError => new XinuError('conflict', 'a sign-in to this site is under way');
const refusal = (why: SignInFailure): XinuError => new XinuError('conflict', wordsOf(why), { reason: why });
