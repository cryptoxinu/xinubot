import type {
  ModelAccounts,
  ModelAccountUse,
  ModelDoor,
  ModelDoorRequest,
  ModelSignIn,
  ModelSignInRequest,
} from '@xinu/proto';
import type { Roster } from '../bots/roster.ts';
import { changeRow, insertRow } from '../connections/rows.ts';
import type { Connections } from '../connections/service.ts';
import { periodsNow } from '../engine/periods.ts';
import type { Reader } from '../engine/rows.ts';
import { countBy, shownTo } from '../engine/usage.ts';
import { ownerZone } from '../engine/zone.ts';
import { XinuError } from '../errors.ts';
import { isHeld } from '../gateway/held.ts';
import type { idMaker } from '../ids.ts';
import { NOT_HERE, forgetSignIn, isPaidFor, isPlanOffered, paidIn } from '../installation/payer.ts';
import { givesTo } from '../models/entry.ts';
import { everyModelIn, placeOf } from '../models/every-model.ts';
import type { ModelFacts } from '../models/facts.ts';
import { checkPlace, socketPath } from '../models/local-socket.ts';
import { vendorName } from '../models/names.ts';
import { type PlanDoor, type PlanSignIn, planDoors, roomNow } from '../models/plan-door.ts';
import { OWN_ADDRESS, checkedAddress, onThisMachine } from '../models/profiles.ts';
import {
  type ModelControl,
  PLAN_RUNTIMES,
  type PlanRuntime,
  type ProfileState,
  type Wire,
} from '../models/types.ts';
import { CLAUDE_PROXY, canSwitch } from '../models/switch-policy.ts';
import { type Vendor, vendorAt } from '../models/vendor-list.ts';
import { itemsInForce } from '../policy/signed-items.ts';
import type { AuditSink, Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import { type AccountPool, type AccountState, accountWords } from './account-pool.ts';
import { dollars } from './automatic-words.ts';
import { readBounds } from './bounds.ts';
import { reasonOf, timeWords } from './labels.ts';
import type { Places } from './places.ts';
import { ROLES } from './types.ts';

export interface SignInParts {
  clock: Clock;
  newId: ReturnType<typeof idMaker>;
  control: () => ModelControl;
  facts: () => ModelFacts;
  roster: () => Roster | null;
  places: Places;
  connections: () => Pick<Connections, 'remove'>;
  audit: () => AuditSink | null;
  /** Whether the word of the owner that nothing is paid beside a plan is signed and holds. */
  isPlanOnly: (runtime: PlanRuntime, id: string) => boolean;
  /** On the computer of another person, where it has to be said whose account each sign-in is (R-248). */
  isHosted: () => boolean;
  pool: Pick<AccountPool, 'accounts' | 'summary'>;
}
/** What stood in the way when a sign-in was looked at just now, by its id. */
export type Looked = ReadonlyMap<string, XinuError>;

/** The steps of a plan at which nobody is signed in. One that was lost is somebody's, and stays what it is. */
const NOBODY_YET: ReadonlySet<string> = new Set(['signed_out', 'waiting', 'failed']);
const isNobodysYet = (s: PlanSignIn | undefined): boolean =>
  s !== undefined && NOBODY_YET.has(s.step) && !(s.step === 'signed_out' && s.isLeaving === true);

/** What the owner reads beside Automatic for their accounts (R-148). The dates of these pages stand in the ruling. */
const SWITCH_TERMS =
  'Anthropic and OpenAI do not want several accounts used to get around their limits, and could limit or close them. With Manual nothing moves until you do it.';
const ONE_PLAN = 'Google allows one plan here, so Xinu Bot never moves between two of them.';

/** A sign-in belongs to the installation, and each space says whether it may use it. The row has to stand somewhere. */
const HOME_SPACE = 'personal';
const ADDRESS_DOOR = 'address';

export interface Row {
  id: string;
  label: string;
  isPaused: boolean;
  waitsForKey: boolean;
  slug: string;
  runtime: PlanRuntime | null;
  auth: string;
  keyName: string;
}
const COLUMNS =
  "SELECT id, label, paused, state, config FROM accounts WHERE kind = 'provider' AND state <> 'removing'";
const textOr = (v: unknown, other: string): string => (typeof v === 'string' ? v : other);
export function rowOf(x: Record<string, unknown>): Row {
  const { provider = {} } = JSON.parse(String(x['config'])) as { provider?: Record<string, unknown> };
  const [id, slug] = [String(x['id']), textOr(provider['slug'], '')];
  const isPlan = provider['kind'] === 'plan_login';
  return {
    ...{ id, slug, label: String(x['label']), isPaused: x['paused'] === 1 },
    waitsForKey: x['state'] === 'needs_sign_in',
    runtime: isPlan ? (PLAN_RUNTIMES.find((r) => r === provider['runtime']) ?? null) : null,
    auth: isPlan ? 'plan' : textOr(provider['auth'], 'api_key'),
    keyName: textOr(provider['keyName'], `provider.${slug}.${id}`),
  };
}
export const rowsOf = (r: Reader): Row[] =>
  r.prepare(`${COLUMNS} ORDER BY created_at, id`).all([]).map(rowOf);
function rowAt(r: Reader, id: string): Row {
  const x = r.prepare(`${COLUMNS} AND id = ?`).get([id]);
  if (x === undefined) throw new XinuError('not_found', 'there is no such sign-in');
  return rowOf(x);
}

/** What a device did to a sign-in that was there. */
export type SignInAct = Exclude<ModelSignInRequest['act'], 'cancel'> | 'take_away';

/** A way to a new sign-in, and what stands behind it. `label`: what the sign-in is called, unless the owner says it. */
type Way = ModelDoor & { label: string; vendor?: Vendor; runtime?: PlanRuntime };

/** The sign-ins at the companies of the models, from the apps: how each stands, the ways to a new one, and its end. */
export class SignIns {
  readonly #o: SignInParts;

  constructor(o: SignInParts) {
    this.#o = o;
  }

  /** Asks them for their lists, as a key can have been handed over since. */
  async look(ids: readonly string[]): Promise<Looked> {
    const facts = this.#o.facts();
    const looked = await Promise.all(
      ids.map(async (id): Promise<[string, XinuError][]> => {
        try {
          await facts.look(id);
          return [];
        } catch (e) {
          return [[id, e instanceof XinuError ? e : new XinuError('provider_error', 'it did not answer')]];
        }
      }),
    );
    return new Map(looked.flat());
  }
  waitsForKey = (r: Reader, id: string): boolean => rowAt(r, id).waitsForKey;
  /** Those of which nobody knows yet whether they work. */
  waiting = (r: Reader): string[] =>
    rowsOf(r).flatMap((x) => (!x.isPaused && (x.waitsForKey || this.#o.facts().isNew(x.id)) ? [x.id] : []));

  list(r: Reader, deviceId: string, looked: Looked): ModelSignIn[] {
    const uses = this.uses(r, deviceId);
    return rowsOf(r).map((x) => this.#view(r, x, { deviceId, looked, use: uses.get(x.id) }));
  }
  view(r: Reader, id: string, deviceId: string, looked: Looked = new Map()): ModelSignIn {
    const use = this.uses(r, deviceId).get(id);
    return this.#view(r, rowAt(r, id), { deviceId, looked, use });
  }

  /** The accounts of one company together, and whether one may take over from another (R-148). */
  accounts(r: Reader): ModelAccounts {
    const { pool } = this.#o;
    const ways = this.#ways();
    const groups = Map.groupBy(pool.accounts(r), (a) =>
      a.claudeProxy === true ? CLAUDE_PROXY : (a.runtime ?? `key:${a.provider}`),
    );
    return {
      ...{ switching: readBounds(r).switching, terms: SWITCH_TERMS, summary: pool.summary(r) },
      groups: [...groups.values()].flatMap((all) => {
        const [one] = all;
        if (one === undefined) return [];
        const { runtime } = one;
        const vendor = this.#o.facts().vendorOf(one.id)?.id;
        const maySwitch = one.claudeProxy === true || (runtime !== null && canSwitch(runtime));
        // Where one plan is all that there may be, there is no way to another.
        const isOnly = runtime !== null && !maySwitch;
        const door = ways.find((w) =>
          one.claudeProxy === true
            ? w.id === CLAUDE_PROXY
            : runtime === null
              ? w.runtime === undefined && w.vendor?.id !== undefined && w.vendor.id === vendor
              : w.runtime === runtime,
        )?.id;
        return [
          {
            ...{ name: one.company, accounts: all.map((a) => a.id), maySwitch },
            ...(door === undefined || isOnly ? {} : { door }),
            ...(isOnly ? { not: ONE_PLAN } : {}),
          },
        ];
      }),
    };
  }
  uses(r: Reader, deviceId: string): Map<string, ModelAccountUse> {
    const [now, zone] = [this.#o.clock.now(), ownerZone(r)];
    const useOf = (a: AccountState): ModelAccountUse => ({
      ...{ status: a.status, words: accountWords(a, now, zone), ...a.used },
      ...given(a, 'leftPct', 'resetsAt', 'cooldownUntil', 'authExpiresAt', 'role'),
    });
    return new Map(this.#o.pool.accounts(r, { seen: shownTo(deviceId) }).map((a) => [a.id, useOf(a)]));
  }

  /** What the person confirms of a sign-in on the computer of another person. Undefined on their own. */
  paidAt(r: Reader, id: string, deviceId: string): { account: string | null } | undefined {
    if (!this.#o.isHosted()) return undefined;
    return { account: this.view(r, id, deviceId).email ?? null };
  }

  #view(
    r: Reader,
    x: Row,
    { deviceId, looked, use }: { deviceId: string; looked: Looked; use: ModelAccountUse | undefined },
  ): ModelSignIn {
    const { clock } = this.#o;
    const facts = this.#o.facts();
    const profile = facts.signIn(x.id);
    const at = profile !== null && !('fault' in profile) ? profile : null;
    const [vendor, address] = [facts.vendorOf(x.id), this.#address(x)];
    const own = facts.vendors().find((v) => x.runtime !== null && v.plans?.includes(x.runtime));
    const { month } = periodsNow(r, clock.now());
    const used = countBy(r, 'u.profile', { ...shownTo(deviceId), period: month }).find((u) => u.key === x.id);
    const monthMicro = used?.costMicro ?? 0;
    const door = x.runtime === null ? undefined : planDoors.get(x.runtime);
    const company = vendor?.name ?? own?.name ?? vendorName(x.slug);
    const how =
      x.runtime === null
        ? this.#ofKey(
            r,
            x,
            address === undefined ? company : x.label,
            at === null ? (profile as { fault: string } | null) : null,
            monthMicro,
            looked,
          )
        : this.#ofPlan(r, x, door, { sharedWith: own?.planSharedWith, deviceId });
    const models =
      at === null
        ? 0
        : this.#o
            .control()
            .models(x.id)
            .filter((m) => m.notInPlan !== true).length;
    const entries = this.#entries(r, x);
    const isPlanOnly = x.runtime !== null && this.#o.isPlanOnly(x.runtime, x.id);
    // What was said of training was said of the account of a plan, and so was the word on what is paid.
    const trainsNot =
      entries.length > 0 && entries.every((e) => e.trains === 'no') && (x.runtime === null || isPlanOnly);
    // The policy looks at the word of each space alone (`refusal` of `models/policy-filter.ts`), so it is named alone too.
    const onlyPublic = entries.filter((e) => e.trains !== 'no').map((e) => e.space);
    return {
      ...{ id: x.id, label: x.label },
      vendor: vendor?.id ?? own?.id ?? x.slug,
      vendorName: company,
      paid: x.runtime === null ? 'use' : 'plan',
      ...(x.isPaused ? { state: 'paused', text: 'Paused' } : how),
      ...(models === 0 ? {} : { models }),
      ...(x.runtime === null ? { monthMicro } : given(own, 'extraUseAsk')),
      ...(door === undefined ? {} : { trainingAsk: door.training.ask, trainingWhere: door.training.where }),
      spaces: entries.map((e) => e.space),
      ...(trainsNot ? { trainsNot } : {}),
      ...(onlyPublic.length === 0 ? {} : { onlyPublic }),
      ...(isPlanOnly ? { noExtraUse: true } : {}),
      ...this.#paid(r, x),
      ...(address === undefined ? {} : { address }),
      usedBy: this.#usedBy(r, x),
      ...(x.auth === 'api_key' ? { keyName: x.keyName } : {}),
      ...(use === undefined ? {} : { account: use }),
    };
  }

  /** `who`: whom the key is for, as the owner knows them. */
  #ofKey(
    r: Reader,
    x: Row,
    who: string,
    bad: { fault: string } | null,
    monthMicro: number,
    looked: Looked,
  ): Pick<ModelSignIn, 'state' | 'text'> {
    if (bad !== null) return { state: 'failed', text: `Its settings are no good: ${bad.fault}` };
    const refused = { state: 'lost', text: 'The key was refused. Hand over another one' } as const;
    const silent = { state: 'failed', text: `${who} does not answer` } as const;
    const code = looked.get(x.id)?.code;
    if (code === 'provider_auth') return refused;
    if (x.waitsForKey) {
      return code === undefined || code === 'not_found'
        ? { state: 'needs_key', text: 'Waits for its key' }
        : code === 'invalid_argument'
          ? { state: 'lost', text: 'This is no key but a sign-in of a program. Hand over an API key' }
          : silent;
    }
    const control = this.#o.control();
    const state = control.profiles().find((p) => p.profile === x.id);
    if (state?.state === 'sign_in_lost') return refused;
    const held = this.#held(r, state);
    if (held !== null) return held;
    const health = control.health().find((h) => h.component === `${x.slug}/${x.id}#catalogue`);
    if (health?.state === 'unverified' && control.models(x.id).length === 0) return silent;
    return { state: 'works', text: monthMicro === 0 ? 'Works' : `Works. ${dollars(monthMicro)} this month` };
  }

  /** The limit that an answer has met, while it holds. */
  #held(r: Reader, p: ProfileState | undefined): Pick<ModelSignIn, 'state' | 'text' | 'fullAgainAt'> | null {
    if (p?.state !== 'quota' && p?.state !== 'cooling') return null;
    const why = reasonOf({ why: p.state, detail: '' }).replace(/^./, (c) => c.toUpperCase());
    return p.until === undefined
      ? { state: 'limit', text: why }
      : { state: 'limit', text: `${why}. Back ${this.#when(r, p.until)}`, fullAgainAt: p.until };
  }

  #ofPlan(
    r: Reader,
    { id }: Row,
    door: PlanDoor | undefined,
    { sharedWith, deviceId }: { sharedWith: string | undefined; deviceId: string },
  ): Partial<ModelSignIn> & Pick<ModelSignIn, 'state' | 'text'> {
    if (door === undefined) return { state: 'failed', text: 'This version has no program for this plan' };
    const { step: program, reason } = door.program();
    if (program === 'installing') return { state: 'getting_ready', text: 'Getting ready' };
    if (program === 'failed')
      return {
        state: 'failed',
        text: `Its program could not be put in place: ${reason ?? 'no reason was given'}`,
      };
    const s = door.signIn(id);
    switch (s.step) {
      case 'signed_out':
        return {
          state: 'signed_out',
          text: s.isLeaving === true ? 'Signed out here, and not yet at the company' : 'Nobody is signed in',
        };
      case 'failed':
        return { state: 'failed', text: `The sign-in did not work: ${s.reason}` };
      case 'lost':
        return { state: 'lost', text: `Signed out ${this.#when(r, s.since)}. Sign in again` };
      case 'waiting': {
        if (s.verificationUrl === undefined) return { state: 'getting_ready', text: 'Getting ready' };
        const text =
          s.isRefused === true
            ? 'That code did not fit. Copy all of it from the page once more'
            : 'Waits for you to sign in';
        // Whoever has the code can sign in with it, so it is for those alone who may also begin a sign-in.
        if (isHeld(r, deviceId)) return { state: 'waiting', text };
        return { state: 'waiting', text, ...given(s, 'verificationUrl', 'userCode', 'takesCode') };
      }
      case 'signed_in': {
        if (door.runtime === 'antigravity' && door.models(id).length === 0)
          return { state: 'failed', text: 'Signed in. The plan models are not available now.' };
        const who = given(s, 'plan', 'email');
        const room = roomNow(door, id, this.#o.clock.now());
        if (room === null) {
          const own = this.#o.control().profiles();
          const held = this.#held(
            r,
            own.find((p) => p.profile === id),
          );
          return { state: 'works', text: 'Signed in', ...held, ...who };
        }
        const usedPct = Math.min(100, Math.max(0, Math.round(room.usedPct)));
        const { fullAgainAt } = room;
        const again = fullAgainAt === undefined ? '' : `, full again ${this.#when(r, fullAgainAt)}`;
        const shared = sharedWith === undefined ? '' : `, shared with ${sharedWith}`;
        const left = usedPct === 100 ? 'At its limit' : `Signed in. ${100 - usedPct}% left`;
        return {
          ...{
            ...who,
            usedPct,
            state: usedPct === 100 ? 'limit' : 'works',
            text: `${left}${again}${shared}`,
          },
          ...(fullAgainAt === undefined ? {} : { fullAgainAt }),
        };
      }
    }
  }
  #when = (r: Reader, at: number): string => timeWords(at, this.#o.clock.now(), ownerZone(r));

  /** The spaces whose signed entry lets them use it, each with what it says of training. */
  #entries(r: Reader, x: Row): { space: string; trains: unknown }[] {
    return itemsInForce(r, 'provider_entry').flatMap(({ key, value, trust }) => {
      const [space = '', slug] = key.split('/');
      if (slug !== x.slug || trust !== 'in_force' || !givesTo(value, space, x.id)) return [];
      return [{ space, trains: (value as { trains?: unknown }).trains }];
    });
  }
  /** Who pays, where that has to be said; `payerAsk` while the person has not said it since the last sign-in. */
  #paid(r: Reader, x: Row): Pick<ModelSignIn, 'payer' | 'payerAsk'> {
    if (!this.#o.isHosted()) return {};
    const inForce = itemsInForce(r, 'provider_entry').filter(
      ({ key, trust }) => trust === 'in_force' && key.endsWith(`/${x.slug}`),
    );
    const said = inForce.flatMap(({ value }) => (isPaidFor(r, value, x.id) ? [paidIn(value, x.id)] : []))[0];
    return said === undefined || said === null ? { payerAsk: true } : { payer: said.by };
  }
  /** The bots that have chosen a model of it for themselves. */
  #usedBy(r: Reader, x: Row): string[] {
    const { places } = this.#o;
    const isIts = (ref: { provider: string; profile?: string }): boolean =>
      ref.provider === x.slug && (ref.profile === undefined || ref.profile === x.id);
    return (this.#o.roster()?.all(r) ?? []).flatMap((b) => {
      const chosen = ROLES.map((role) => places.read(r, { scope: 'bot', id: b.slug, role }));
      const refs = chosen.flatMap((c) => (c === null || c === 'writing' ? [] : c.refs));
      return b.state === 'active' && refs.some(isIts) ? [b.file?.name ?? b.slug] : [];
    });
  }

  /** The ways that lead somewhere: not one to a second plan where there may be one, but the way on with what was begun. */
  doors = (r: Reader): ModelDoor[] =>
    this.#ways()
      .filter(
        ({ runtime }) =>
          this.#onlyPlan(r, runtime) === undefined ||
          (runtime !== undefined && this.#begun(r, runtime, '') !== undefined),
      )
      .map(({ id, name, asks, address }) => ({
        ...{ id, name, asks },
        ...(address === undefined ? {} : { address }),
      }));
  #ways(): Way[] {
    const vendors = this.#o.facts().vendors();
    const ofVendors = vendors.flatMap((vendor): Way[] => {
      const { address } = vendor;
      const name = vendor.name ?? vendorName(vendor.wire);
      const plans = planDoors
        .keys()
        .filter((runtime) => vendor.plans?.includes(runtime))
        .filter((runtime) => !this.#o.isHosted() || isPlanOffered(runtime));
      return [
        ...plans.map((runtime): Way => {
          // The owner knows a plan by the product that they pay for.
          const product = vendor.planSharedWith ?? name;
          return {
            ...{ id: `${runtime}-plan`, name: product, label: `${product} plan`, asks: ['plan'] },
            ...{ vendor, runtime },
          };
        }),
        {
          ...{ id: `${vendor.id ?? vendor.wire}-key`, name: `${name} key`, label: `${name} key`, vendor },
          ...(address === undefined ? { asks: ['key'] } : { asks: ['key', 'address'], address }),
        },
      ];
    });
    if (!this.#o.isHosted() && vendors.some((v) => v.wire === 'anthropic'))
      ofVendors.push({
        id: CLAUDE_PROXY,
        name: 'Claude proxy',
        label: 'Claude proxy',
        asks: ['address', 'name', 'key'],
      });
    const name = 'Another address';
    return [...ofVendors, { id: ADDRESS_DOOR, name, label: name, asks: ['address', 'name', 'key'] }];
  }

  /**
   * The one way in which a sign-in is made, a plan's as well (R-563). It waits for its key, or for the owner at the
   * vendor. A plan that was begun and at which nobody has signed in yet is gone on with: neither a second tap nor an
   * answer that got lost makes another account.
   */
  open(
    t: Tx,
    doorId: string,
    q: Pick<ModelDoorRequest, 'label' | 'address' | 'withoutKey'>,
    { plansOnly, by }: { plansOnly: boolean; by: string },
  ): string {
    const { clock, newId, audit } = this.#o;
    const way = this.#ways().find((w) => w.id === doorId);
    if (way === undefined) throw new XinuError('not_found', 'there is no such way to a model');
    if (plansOnly && way.runtime === undefined)
      throw new XinuError('policy_blocked', 'a key or an address is set up in the app');
    const label = q.label?.trim() ?? '';
    if (way.runtime !== undefined && (q.address !== undefined || q.withoutKey !== undefined))
      throw new XinuError('invalid_argument', 'a plan has a name and nothing else', {
        field: q.address === undefined ? 'withoutKey' : 'address',
      });
    const begun = way.runtime === undefined ? undefined : this.#begun(t, way.runtime, label);
    if (begun !== undefined) return begun;
    const only = this.#onlyPlan(t, way.runtime);
    if (only !== undefined)
      throw new XinuError(
        'conflict',
        `Google allows one plan here, and ${only.label} is it. Sign in there, or take it away first.`,
      );
    const provider =
      way.runtime === undefined ? this.#keyed(t, way, q, label) : this.#plan(t, way, way.runtime);
    const needsKey = way.runtime === undefined && q.withoutKey !== true;
    const names = new Set(rowsOf(t).map((x) => x.label));
    const id = newId('acc');
    insertRow(t, clock, {
      ...{ id, space: HOME_SPACE, kind: 'provider', connection: null, config: { provider } },
      label: free(label === '' ? way.label : label, names, ' '),
      ...(needsKey ? {} : { state: 'ok' as const }),
    });
    const at =
      'socket' in provider && provider.socket !== undefined
        ? 'Claude proxy on a private socket'
        : 'baseUrl' in provider && provider.baseUrl !== undefined
          ? placeName({ wire: provider.wire, baseUrl: provider.baseUrl }, this.#o.facts().vendors())
          : companyOf(way.vendor, provider.slug);
    const said = { account: id, service: provider.slug, added: true, at, deviceId: by };
    audit()?.append(t, { kind: 'sign_in', body: said });
    return id;
  }
  /** For a key that is at the Mac already, under a name that no sign-in has. */
  openFor = (t: Tx, wire: Wire, keyName: string): boolean => {
    const { clock, newId } = this.#o;
    const way = this.#ways().find((w) => w.runtime === undefined && w.vendor?.wire === wire);
    if (way === undefined) return false;
    const names = new Set(rowsOf(t).map((x) => x.label));
    insertRow(t, clock, {
      ...{ id: newId('acc'), space: HOME_SPACE, kind: 'provider', connection: null, state: 'ok' as const },
      config: { provider: { ...this.#keyed(t, way, {}, ''), keyName } },
      label: free(way.label, names, ' '),
    });
    return true;
  };
  /** Who did it, for the card after "This was not me", which has to name it also when the row is gone. */
  #note(t: Tx, x: Row, act: SignInAct, by: string): void {
    const facts = this.#o.facts();
    const plan = facts.vendors().find((v) => x.runtime !== null && v.plans?.includes(x.runtime));
    const at = this.#address(x) ?? companyOf(plan ?? facts.vendorOf(x.id) ?? undefined, x.slug);
    const body = { account: x.id, service: x.slug, act, at, deviceId: by };
    this.#o.audit()?.append(t, { kind: 'sign_in', body });
  }
  /** The host of one that is at no company known here. */
  #address({ id }: Row): string | undefined {
    const facts = this.#o.facts();
    const p = facts.signIn(id);
    if (p === null || 'fault' in p || p.kind !== 'endpoint') return undefined;
    return vendorAt({ vendors: facts.vendors() }, p) === undefined
      ? (p.socket ?? new URL(p.baseUrl).host)
      : undefined;
  }
  /** Of a company that allows one plan (R-714): the one that is there, also while it is paused or signed out. */
  #onlyPlan = (r: Reader, runtime: PlanRuntime | undefined): Row | undefined =>
    runtime === undefined || canSwitch(runtime) ? undefined : rowsOf(r).find((x) => x.runtime === runtime);
  #begun(r: Reader, runtime: PlanRuntime, label: string): string | undefined {
    const door = planDoors.get(runtime);
    return rowsOf(r).find(
      (x) =>
        x.runtime === runtime &&
        !x.isPaused &&
        (label === '' || label === x.label) &&
        isNobodysYet(door?.signIn(x.id)),
    )?.id;
  }
  /**
   * A slug for each plan alone, as what the owner signs of a plan (that nothing is paid beside it) speaks of one account,
   * and two accounts in one entry would overwrite each other's.
   */
  #plan(t: Tx, { vendor }: Way, runtime: PlanRuntime): { slug: string; kind: string; runtime: string } {
    const taken = new Set([
      ...rowsOf(t).map((x) => x.slug),
      ...itemsInForce(t, 'provider_entry').map(({ key }) => key.split('/')[1] ?? ''),
    ]);
    const base = slugOf(vendor);
    const slug = taken.has(base) ? free(`${base}-plan`, taken, '-') : base;
    return { slug, kind: 'plan_login', runtime };
  }
  #keyed(
    t: Tx,
    { id, vendor, address: preset }: Way,
    { address: asked, withoutKey }: Pick<ModelDoorRequest, 'address' | 'withoutKey'>,
    label: string,
  ): { slug: string; wire: Wire; baseUrl?: string; socket?: string; auth: string } {
    if (asked !== undefined && vendor !== undefined && preset === undefined)
      throw new XinuError('invalid_argument', 'the address of this company is known', { field: 'address' });
    const given = asked?.trim() ?? preset;
    const proxy = id === CLAUDE_PROXY;
    if ((id === ADDRESS_DOOR || proxy) && (given === undefined || label === ''))
      throw new XinuError('invalid_argument', 'another address needs the address and a name', {
        field: given === undefined ? 'address' : 'label',
      });
    if (proxy && given?.startsWith('/')) {
      const socket = socketPath(given);
      checkPlace(socket);
      const slug = this.#slugFor(t, CLAUDE_PROXY, `socket:${socket}`);
      return { slug, wire: 'anthropic', socket, auth: withoutKey === true ? 'none' : 'api_key' };
    }
    if (withoutKey === true && id !== ADDRESS_DOOR)
      throw new XinuError('invalid_argument', 'this company asks for a key', { field: 'withoutKey' });
    const wire = proxy ? 'anthropic' : (vendor?.wire ?? 'openai_compatible');
    const baseUrl = given === undefined ? undefined : checkedAddress(given);
    // A second account can take over an idle port. Verify the server before handing it the proxy key.
    if (proxy && !baseUrl?.startsWith('https://'))
      throw new XinuError('invalid_argument', 'use a private socket path or an HTTPS proxy', {
        field: 'address',
      });
    if (baseUrl !== undefined && this.#o.isHosted() && onThisMachine(baseUrl))
      throw new XinuError(
        'unsupported',
        'a model on this computer is another person’s, so your bots cannot use it',
        {
          field: 'address',
        },
      );
    const slug = this.#slugFor(
      t,
      proxy ? CLAUDE_PROXY : vendor === undefined ? slugFrom(label) : slugOf(vendor),
      baseUrl ?? OWN_ADDRESS[wire],
    );
    return {
      ...{ slug, wire, auth: withoutKey === true ? 'none' : 'api_key' },
      ...(baseUrl === undefined ? {} : { baseUrl }),
    };
  }

  /**
   * One slug is one bill and one address, and an entry that the owner signed for a slug speaks of the place that it had
   * then. So a new sign-in shares the slug of one at the same place, and never takes over an entry of one that is gone.
   */
  #slugFor(t: Tx, base: string, place: string | undefined): string {
    const facts = this.#o.facts();
    const rows = rowsOf(t);
    const at = (id: string): string | null => {
      const p = facts.signIn(id);
      return p === null || 'fault' in p ? null : placeOf(p);
    };
    const entries = itemsInForce(t, 'provider_entry').map(({ key, value }) => ({
      slug: key.split('/')[1],
      value,
    }));
    const isFree = (slug: string): boolean => {
      const same = rows.filter((x) => x.slug === slug);
      if (same.length > 0) return same.every((x) => at(x.id) === place);
      return entries.filter((e) => e.slug === slug).every(({ value }) => isOnlyFor(value, place));
    };
    if (isFree(base)) return base;
    for (let n = 2; ; n++) if (isFree(`${base}-${n}`)) return `${base}-${n}`;
  }

  /**
   * At the program of a plan, which alone knows what a sign-in is. A code goes there and is kept nowhere. When the
   * company could not be told of a sign-out, the account is taken away, as Connections goes on telling them for a day.
   */
  async act(
    store: Pick<Store, 'readTx' | 'tx'>,
    id: string,
    { act, code, label: name }: ModelSignInRequest,
    by: string,
  ): Promise<void> {
    const row = store.readTx((r) => rowAt(r, id));
    if (act === 'rename') return store.tx((t) => this.#rename(t, row, name, by));
    const { runtime, label } = row;
    const door = runtime === null ? undefined : planDoors.get(runtime);
    if (door === undefined)
      throw new XinuError(
        'unsupported',
        runtime === null ? 'a key has no sign-in to begin' : 'nothing here can use this plan',
      );
    // One can have come along with a copy from a computer of the own.
    if (act === 'start' && this.#o.isHosted() && !isPlanOffered(runtime))
      throw new XinuError('unsupported', NOT_HERE);
    // Before it is done, as the answer can get lost, and the program goes on after it.
    if (act !== 'cancel') store.tx((t) => this.#note(t, row, act, by));
    if (act === 'start') await door.start(id);
    else if (act === 'cancel') await door.cancel(id);
    else if (act === 'sign_out')
      await door.signOut(id).catch(() => {
        store.tx((t) => this.remove(t, id, by));
        throw new XinuError(
          'provider_error',
          `${label} is not used any more, but the company could not be told yet. Xinu Bot goes on trying for a day`,
        );
      });
    else if (code === undefined)
      throw new XinuError('invalid_argument', 'there is no code', { field: 'code' });
    else if (door.code === undefined)
      throw new XinuError('unsupported', 'its page takes a code and shows none');
    else await door.code(id, code);
  }

  /** A name is the owner's own word for it. Two with the same could not be told from each other where one is chosen. */
  #rename(t: Tx, row: Row, name: string | undefined, by: string): void {
    const label = name?.trim() ?? '';
    const field = { field: 'label' };
    if (label === '') throw new XinuError('invalid_argument', 'a sign-in needs a name', field);
    if (label === row.label) return;
    if (rowsOf(t).some((x) => x.id !== row.id && x.label.toLowerCase() === label.toLowerCase()))
      throw new XinuError('conflict', 'another sign-in has this name already', field);
    this.#note(t, row, 'rename', by);
    changeRow(t, this.#o.clock, row.id, { label });
  }

  /**
   * Nothing uses it from here on. Connections takes it away as it does every account, goes on with that after a restart,
   * and calls what `signInSource` gives it.
   */
  remove(t: Tx, id: string, by: string): void {
    this.#note(t, rowAt(t, id), 'take_away', by);
    // To Connections a row that never worked holds nothing. A key that was refused stands at Xinu Host all the same.
    changeRow(t, this.#o.clock, id, { connection: { inForce: 1 } });
    this.#o.connections().remove(t, id);
    forgetSignIn(t, id);
  }
}

/** Those of these fields that are there. */
export const given = <T extends object, K extends keyof T>(
  from: T | undefined,
  ...names: K[]
): Partial<Pick<T, K>> =>
  Object.fromEntries(names.flatMap((k) => (from?.[k] === undefined ? [] : [[k, from[k]]]))) as Partial<
    Pick<T, K>
  >;

/** Whether an entry gives nothing to any other place than this one. */
function isOnlyFor(value: unknown, place: string | undefined): boolean {
  const v = value as { everyModel?: Record<string, unknown> } | null;
  const places = Object.keys(v?.everyModel ?? {}).flatMap((id) => everyModelIn(value, id)?.at ?? []);
  return places.length > 0 && places.every((at) => at === place);
}
const companyOf = (v: (Pick<Vendor, 'name'> & { wire?: string }) | undefined, slug: string): string =>
  v?.name ?? vendorName(v?.wire ?? slug);
/** The company at an address, or its host where none is known. A name that somebody gave it says nothing of that. */
function placeName(p: { wire: Wire; baseUrl: string }, vendors: Vendor[]): string {
  const v = vendorAt({ vendors }, p);
  return v === undefined ? new URL(p.baseUrl).host : companyOf(v, '');
}
/** Under this name the prices and the bill of a company are kept. */
const slugOf = (v: Vendor | undefined): string =>
  v === undefined || v.wire === 'openai_compatible' ? (v?.id ?? 'provider') : v.wire;
const slugFrom = (label: string): string =>
  label
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, 40)
    .replace(/-+$/, '') || 'provider';
function free(name: string, taken: ReadonlySet<string>, mark: string): string {
  if (!taken.has(name)) return name;
  for (let n = 2; ; n++) if (!taken.has(`${name}${mark}${n}`)) return `${name}${mark}${n}`;
}
