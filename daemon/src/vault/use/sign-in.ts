import type { ActionContent, HelperParams } from '@xinu/proto';
import { actionDigest, sha256Hex } from '@xinu/proto/signing';
import type { LoginField } from '../../browser/page/login.ts';
import type { Seen, Site } from '../../browser/sites.ts';
import type { OpenTab } from '../../browser/tabs.ts';
import type { SignInFailure, SignInResult } from '../../browser/types.ts';
import type { FillOrder, Filled, Released } from '../../credentials/fill.ts';
import { type CodeSources, LOOK_MS } from '../../credentials/codes.ts';
import { linkOf, writeLink } from '../../credentials/link.ts';
import { actionContent } from '../../engine/freeze.ts';
import { defineFaultPoints, fault } from '../../engine/fault.ts';
import { type Reader, isPaused, readAction, readRun } from '../../engine/rows.ts';
import type { Run } from '../../engine/types.ts';
import { XinuError } from '../../errors.ts';
import type { Helper } from '../../helper/client.ts';
import type { NewId } from '../../ids.ts';
import type { Logger } from '../../log.ts';
import type { Policy } from '../../policy/types.ts';
import type { AuditSink, Clock } from '../../ports.ts';
import type { Store, Tx } from '../../store/index.ts';
import type { SignInTier } from '../../tools/sign-in/sign-in-tool.ts';
import type { Offers } from './offers.ts';
import { type LoginUse, PAYLOAD, loginFor, stillMay, targetOf } from './plan.ts';
import { REFUSED, endUse, forgetWay, insertUse, moveUse, noteRefused, noteWay } from './rows.ts';

FAULT: defineFaultPoints('vault_use', ['vault.use_released', 'vault.use_sent', 'vault.use_typed']);

/** A code is worked out once more when the first came at the end of its half minute. */
const MOST_CODES = 2;
/** So long a sign-in may take from the release of the login on. Xinu Host counts the same for the code. */
const AFTER_RELEASE_MS = 300_000;

/** What `Fill` needs from here, and what of the browser writes down how it went. */
export interface UseParts {
  clock: Clock;
  log: Logger;
  newId: NewId;
  store: () => Store;
  helper: () => Helper | null;
  audit: () => AuditSink;
  policy: () => Pick<Policy, 'authority'>;
  offers: Offers;
  /** Where else a code can be read, when the vault has no seed for it. */
  codes: () => Pick<CodeSources, 'read'> | null;
  fill: { run(o: FillOrder): Promise<Filled> };
  /** Whether nobody has to sign in there for this run, by what is known without a look at the page. */
  isClosed(account: string, run: Run): boolean;
  tabOf(lease: string): OpenTab | null;
  siteOf(tab: OpenTab): Site | null;
  claim(t: Tx, seen: Seen): { from: number; to: number } | null;
  /** After each use: many in a short time are told. */
  used(t: Tx, item: string): void;
}

type Run1 = Parameters<SignInTier['run']>[0];
type Refused = Exclude<SignInFailure, 'needs_code' | 'to_confirm'>;

/** Of one use, from the first line in the log to its end. */
interface Use {
  id: string;
  login: LoginUse;
  run: Run;
  root: string;
  account: string;
  binding: number;
  address: string;
  content: ActionContent;
  authority: HelperParams['vault.release']['authority'];
  endsAt: number;
  signal: AbortSignal;
  gaveUp: boolean;
}

/**
 * Signs in with a login that the owner keeps (L82a, R-671). A value is asked for in one place, `#release`, and goes to
 * one place, the page that `Fill` has looked at. Neither the bot nor what is written here ever has it.
 */
export class VaultSignIn implements SignInTier {
  readonly tier = 1;
  readonly #p: UseParts;

  constructor(p: UseParts) {
    this.#p = p;
  }

  uses(o: Parameters<NonNullable<SignInTier['uses']>>[0]): ReturnType<NonNullable<SignInTier['uses']>> {
    const u = this.#p.store().readTx((r) => loginFor(r, o, (a, run) => this.#p.isClosed(a, run)));
    if (u === null) return null;
    return { asks: !u.isAlways, account: u.account, target: targetOf(u), payload: PAYLOAD };
  }

  async run(a: Run1): Promise<SignInResult> {
    const { clock, fill, store } = this.#p;
    const tab = this.#p.tabOf(a.leaseId);
    const site = tab === null ? null : this.#p.siteOf(tab);
    const use = store().readTx((r) => this.#useOf(r, a));
    if (tab === null || site === null || use === null) return no('needs_owner');
    store().tx((t) => {
      const { item, version, place } = use.login;
      insertUse(
        t,
        {
          ...{ id: use.id, item, version, place, bot: use.run.bot, run: use.run.id, root: use.root },
          ...{ origin: use.run.origin, account: use.account, under: use.authority ? 'once' : 'always' },
        },
        clock.now(),
      );
      this.#p.used(t, item);
    });
    try {
      let done = await fill.run({
        ...{ tab, site, address: use.address, opens: true },
        // The owner has just said yes to this page's site. Without them it has to be the page of the last time (rule 24).
        flow: use.authority === undefined ? (use.login.way?.flow ?? []) : null,
        release: () => this.#release(use),
        halted: () => this.#halted(use),
        sending: () => {
          this.#sending(use);
        },
        over: (d) => {
          this.#over(use, d);
        },
      });
      for (let n = 0; 'code' in done; n++) {
        const code = n < MOST_CODES ? await this.#code(use, n > 0) : null;
        if (code === null) {
          use.gaveUp = true;
          await done.giveUp();
          return no('needs_owner');
        }
        done = await done.code(() => Promise.resolve(code));
      }
      return this.#told(use, done);
    } catch (e) {
      // What went wrong could name what was typed, so only its kind is written down.
      this.#p.log.error('vault.use', new Error(e instanceof XinuError ? e.code : 'failed'));
      const went = store().tx((t) => this.#broken(t, use));
      return no(went);
    }
  }

  /** What the owner approved, or what "Always" covers now. */
  #useOf(r: Reader, a: Run1): Use | null {
    const run = readRun(r, a.runId);
    const login = loginFor(r, { runId: a.runId, account: a.accountId, site: '' }, () => false);
    if (login === null) return null;
    const { binding, loginUrl } = linkOf(r, a.accountId);
    const action = a.actionId === '' ? null : readAction(r, a.actionId);
    const authority = action === null ? null : this.#p.policy().authority(action.id);
    if (authority === null ? !login.isAlways : !isSame(action?.target, login)) return null;
    const content: ActionContent =
      action === null || authority === null
        ? {
            ...{
              v: 1,
              tool: 'sign_in',
              operation: 'sign_in',
              bot: run.bot,
              space: run.space,
              machine: 'host',
            },
            ...{ binding, target: targetOf(login), payloadSha256: sha256Hex(PAYLOAD) },
          }
        : actionContent(action);
    const { place, way } = login;
    return {
      ...{
        id: action?.id ?? this.#p.newId('act'),
        login,
        run,
        root: run.rootId,
        account: a.accountId,
        binding,
      },
      address: way?.loginUrl ?? loginUrl ?? place.loginUrl ?? a.signInUrl,
      ...{ content, authority: authority ?? undefined, signal: a.signal, gaveUp: false },
      endsAt: this.#p.clock.now() + AFTER_RELEASE_MS,
    };
  }

  /** Why nothing more may go into the page. Null: it may. */
  #halted(u: Use): SignInFailure | null {
    if (u.signal.aborted) return 'cancelled';
    if (this.#p.clock.now() >= u.endsAt) return 'expired';
    return this.#p.store().readTx((r) => {
      if (isPaused(r)) return 'cancelled';
      if (linkOf(r, u.account).binding !== u.binding) return 'account_changed';
      return stillMay(r, u.login, u.authority === undefined) ? null : 'denied';
    });
  }
  #sending(u: Use): void {
    if (this.#halted(u) !== null) throw new XinuError('conflict', 'this use of the vault was stopped');
    this.#p.store().tx((t) => {
      moveUse(t, u.id, 'sent');
    });
    FAULT: fault('vault.use_sent');
  }

  /** The one place of the daemon where a kept login comes out of Xinu Host for a bot. */
  async #release(u: Use): Promise<Released | { refused: SignInFailure }> {
    const why = this.#halted(u);
    if (why !== null) return { refused: why };
    const { content, authority, login, run } = u;
    const helper = this.#p.helper();
    if (helper === null) return { refused: 'denied' };
    const wrap = authority === undefined ? null : this.#p.offers.wrapOf(u.id);
    const root = this.#p.store().readTx((r) => readRun(r, u.root).bot);
    this.#p.store().tx((t) => {
      moveUse(t, u.id, 'released');
    });
    FAULT: fault('vault.use_released');
    let fields;
    try {
      ({ fields } = await helper.call('vault.release', {
        ...{ content, payload: Buffer.from(PAYLOAD).toString('base64'), envelope: login.envelope },
        ...{ run: u.root, origin: run.origin, root },
        ...(authority === undefined ? {} : { authority }),
        ...(wrap === null ? {} : { wrap }),
        ...(authority !== undefined || login.hostWrap === null ? {} : { hostWrap: login.hostWrap }),
      }));
    } catch (e) {
      const code = e instanceof XinuError ? e.code : '';
      // A clear no has given nothing out. After any other end the answer may have been on its way.
      if (CLEAR.has(code)) this.#end(u, REFUSED, code);
      return { refused: code === 'host_locked' ? 'host_locked' : 'denied' };
    }
    return this.#given(
      u,
      fields.map(({ name, value }) => ({ name: name === 'user' ? 'username' : 'password', value })),
    );
  }
  #given(u: Use, fields: { name: LoginField; value: string }[]): Released | { refused: SignInFailure } {
    const bytes = fields.map(({ name, value }) => ({ name, value: new TextEncoder().encode(value) }));
    const wipe = (): void => {
      for (const { value } of bytes) value.fill(0);
    };
    const late = this.#halted(u);
    if (late === null) return { fields: bytes, wipe };
    wipe();
    return { refused: late };
  }

  /** From the seed that is kept beside the password, or else once from the message that the site has sent. */
  async #code(u: Use, isAgain: boolean): Promise<Released | { refused: SignInFailure } | null> {
    const seeded = await this.#fromSeed(u);
    if (seeded !== null || isAgain) return seeded;
    const { clock, codes } = this.#p;
    const until = Math.min(clock.now() + LOOK_MS, u.endsAt);
    const isOver = (): boolean => this.#halted(u) !== null;
    const code = (await codes()?.read({ signIn: u.id, account: u.account, until, isOver })) ?? null;
    return code === null ? null : this.#given(u, [{ name: 'code', value: code }]);
  }
  /** Null: there is none. */
  async #fromSeed(u: Use): Promise<Released | { refused: SignInFailure } | null> {
    try {
      const { code } = (await this.#p.helper()?.call('vault.code', {
        ...{ digest: actionDigest(u.content), run: u.root },
      })) ?? { code: null };
      return code === null ? null : this.#given(u, [{ name: 'code', value: code }]);
    } catch (e) {
      if (!(e instanceof XinuError)) throw e;
      return null;
    }
  }

  /** What came of the page, before the bot gets the tab back. */
  #over(u: Use, done: Filled): void {
    if ('code' in done) return;
    FAULT: fault('vault.use_typed');
    this.#p.store().tx((t) => {
      const { item, version } = u.login;
      const way = 'flow' in done ? { item, version, loginUrl: u.address, flow: done.flow } : null;
      const { result } = done;
      // The site may show no name. The owner has confirmed this very login there before, so it is them again.
      if (way !== null && (result.ok || u.login.way !== null)) {
        const seen = 'seen' in done ? done.seen : { account: u.account, binding: u.binding, who: null };
        const claimed = this.#p.claim(t, seen);
        if (claimed === null) return this.#endIn(t, u, 'account_changed');
        writeLink(t, u.account, { loginUrl: u.address, flow: way.flow, binding: claimed.to });
        noteWay(t, u.account, 'kept', way);
        return this.#endIn(t, u, 'ok');
      }
      if (result.ok) return;
      const { reason } = result;
      if (way !== null) noteWay(t, u.account, 'tried', { ...way, binding: u.binding });
      if (reason === 'rejected') noteRefused(t, u.account, { item, version });
      if (reason === 'flow_changed') forgetWay(t, u.account);
      this.#endIn(t, u, u.gaveUp ? 'needs_code' : reason);
    });
  }
  #told(u: Use, { result }: Filled): SignInResult {
    const outcome = this.#p
      .store()
      .readTx((r) => r.prepare('SELECT outcome FROM vault_uses WHERE id = ?').get([u.id])?.['outcome']);
    if (outcome === 'ok') return { ok: true, how: 'vault' };
    const reason = result.ok ? 'account_changed' : result.reason;
    // Nothing was typed, so the owner can still do it by hand; or it is for them to say that it worked.
    return no(BY_HAND.has(reason) ? 'needs_owner' : reason);
  }
  #broken(t: Tx, u: Use): Refused {
    const phase = t.prepare('SELECT phase FROM vault_uses WHERE id = ?').get([u.id])?.['phase'];
    const isOut = phase === 'sent';
    this.#endIn(t, u, isOut ? 'unconfirmed' : 'failed');
    return isOut ? 'unconfirmed' : 'needs_owner';
  }

  #end(u: Use, outcome: string, why?: string): void {
    this.#p.store().tx((t) => {
      this.#endIn(t, u, outcome, why);
    });
  }
  #endIn(t: Tx, u: Use, outcome: string, why?: string): void {
    if (!endUse(t, u.id, outcome, this.#p.clock.now())) return;
    const { item, version, place } = u.login;
    this.#p.audit().append(t, {
      kind: 'vault',
      body: {
        ...{ item, version, what: 'use', place: place.origin, run: u.run.id, by: u.run.bot, outcome },
        ...{ digest: actionDigest(u.content), under: u.authority === undefined ? 'always' : 'once' },
        ...(why === undefined ? {} : { why }),
      },
    });
  }
}

const no = (reason: SignInFailure): SignInResult & { ok: false } => ({ ok: false, reason });
/** Xinu Host has said no, and so it gave nothing. */
const CLEAR: ReadonlySet<string> = new Set([
  ...[
    'policy_blocked',
    'needs_approval',
    'approval_mismatch',
    'approval_expired',
    'bad_signature',
    'conflict',
  ],
  ...['device_revoked', 'stale_epoch', 'invalid_argument', 'not_found', 'unsupported', 'host_locked'],
  'vault_unavailable',
]);
const BY_HAND: ReadonlySet<SignInFailure> = new Set<SignInFailure>([
  ...(['to_confirm', 'needs_code', 'no_form', 'flow_changed', 'unsafe_page', 'wrong_page'] as const),
  ...(['new_account', 'denied', 'account_changed'] as const),
]);
/** The login on the card is the one that would be used now. */
const isSame = (target: unknown, u: LoginUse): boolean => {
  const its = target as { item?: unknown; version?: unknown; place?: { origin?: unknown } } | undefined;
  return its?.item === u.item && its.version === u.version && its.place?.origin === u.place.origin;
};
