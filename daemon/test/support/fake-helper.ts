import { generateKeyPairSync } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { type Duplex, duplexPair } from 'node:stream';
import {
  type ErrorCode,
  type HealthResult,
  type HelperMethod,
  type HelperParams,
  type HelperResults,
  type Json,
  type JsonObject,
  type LinkPlace,
  PROTOCOL_VERSION,
  type PairingOffer,
  type PolicyClosed,
  type PolicyRule,
  type PolicyTold,
  type SessionState,
} from '@xinu/proto';
import { keyIdOf } from '@xinu/proto/keys';
import { helperMethods, validateErrorBody } from '@xinu/proto/validators';
import { FolderDestination } from './folder-destination.ts';
import { HostMemory } from './host-memory.ts';
import { XinuError } from '../../src/errors.ts';
import { FakeStage, StageRefusal } from './fake-stage.ts';
import { FakeVault, VaultRefusal } from './fake-vault.ts';
import { type HelperTransport, streamTransport } from '../../src/helper/transport.ts';
import { swapFiles } from './swap-files.ts';

type Fixture =
  | Json
  | { error: ErrorCode; details?: JsonObject }
  /** Undefined: this time it answers as it does without one. */
  | ((params: Json) => Json | undefined | Promise<Json | undefined>);
export type FixtureMap = Partial<Record<HelperMethod, Fixture>>;
export type SwitchMap = Record<string, boolean>;
export type PermissionMap = Record<string, HealthResult['namespaces'][number]['permission']>;

export interface FakeHelperOptions {
  fixtures: FixtureMap;
  switches?: SwitchMap;
  permissions?: PermissionMap;
  session?: Partial<SessionState>;
  secrets?: Record<string, string>;
  /** The version of Xinu Host, and so of the daemon that it starts. */
  appVersion?: string;
  /** What this Mac remembers from an earlier daemon. */
  memory?: HostMemory;
  /** The folder that the owner chose for backups, and the data folder. */
  backup?: { root: string; data: string };
  /** The vault of a Xinu Host that was there before. */
  vault?: FakeVault;
  /** How long each answer waits. */
  delayMs?: number;
  /** The end of the helper; without it the fake makes a pair and `transport` holds the other one. */
  stream?: Duplex;
}

const NAMESPACES = [
  ...['apple.calendar', 'apple.contacts', 'apple.messages', 'backup', 'desktop', 'files', 'node'],
];
const ACCOUNT = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const str = (v: Json | undefined): string => (typeof v === 'string' ? v : '');
const kindOf = (name: string): string => name.slice(0, name.indexOf('.'));
const isBundle = (name: string): boolean => /^(connector|mcp)$/.test(kindOf(name)) && isSecret(name);

/** The forms of contracts, section 8. */
function isSecret(name: string): boolean {
  if (['daemon.identity', 'push.apns', 'backup.key', 'backup.incoming', 'errands.key'].includes(name))
    return true;
  const [kind = '', id = '', field, ...more] = name.split('.');
  if (more.length > 0 || !ACCOUNT.test(id)) return false;
  if (kind === 'site') return field !== undefined && ACCOUNT.test(field);
  if (kind === 'provider' && field !== undefined) return ACCOUNT.test(field);
  return field === undefined && ['provider', 'hook', 'connector', 'mcp', 'system'].includes(kind);
}

class Refusal extends Error {
  readonly code: ErrorCode;
  readonly details: JsonObject | undefined;
  constructor(code: ErrorCode, message: string, details?: JsonObject) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

/** What waited for an answer when the daemon ended. */
export class Gone extends Error {
  constructor() {
    super('the daemon is gone');
  }
}

/** Speaks the lines of Xinu Host, so that the daemon is tested without a Mac. */
export class FakeHelper {
  /** Every call that arrived, refused ones included. Of one that holds values only its name, as they stay nowhere. */
  readonly calls: { method: string; params: Json }[] = [];
  /** Who may call over the link, as the daemon said it last. */
  admitted: HelperParams['system.link_admit'] | null = null;
  /** Whom Xinu Host can wake, as the daemon said it last. */
  alarms: HelperParams['system.alarm_devices']['devices'] | null = null;
  /** The network that this Mac stands in. */
  network: NonNullable<HelperResults['system.network_mark']['mark']> | null = null;
  /** Runs with each new list. */
  onAdmitted: () => void = () => undefined;
  /** Dials a new Mac with this link key, and says where that one finds this Mac. Null: nobody answers there. */
  reaches: (key: string) => LinkPlace | null = () => null;
  /** The offers whose Mac it has dialled. */
  readonly #dialled = new Set<string>();
  readonly secrets: Map<string, string>;
  readonly vault: FakeVault;
  readonly stage: FakeStage;
  readonly transport: HelperTransport;
  /** The keys, grants and rules that Xinu Host knows. */
  readonly memory: HostMemory;
  /** The owner says yes at the Mac only when this is over. */
  ownerThinks: Promise<void> = Promise.resolve();
  /** What macOS says of its memory. Until a test sets it this Xinu Host does not know, as an older one. */
  macMemory: HealthResult['memory'];
  /** What is free where the data lies. */
  freeDisk = 100_000_000_000;
  /** What is free on the whole start disk, where the data has a volume of its own. Undefined: it has none. */
  freeOutside: number | undefined;
  /** What the disk holds that both speak of. Undefined: it is not said, and nobody is told early that it fills up. */
  diskSize: number | undefined;
  /** How the volume of the data is, on a Mac where the setup made one. */
  volume: 'open' | 'locked' | 'missing' | 'wrong' | undefined;
  /** How the Mac is set. As a rule everything is as it has to be, on a Mac without a battery. */
  readiness: HelperResults['system.readiness'] = {
    ...{ sleepAfterMinutes: 0, lidClosed: false, hasDisplay: true },
    ...{ restartsAfterPowerCut: true, loginDoorOpen: false },
  };
  /** The record of an installation of another person. Null: the owner's own computer. */
  hosted: HelperResults['system.record']['record'] | null = null;
  /** What the one who watches the host says of it. Null: nobody can read it. */
  level: HelperResults['system.level']['level'] | null = 'green';
  /** Whether the build that the owner agrees to is the one that it has checked. */
  agrees = true;
  operatorActs: HelperResults['system.operator_acts']['acts'] = [];
  /** `taken`: by another installation of this host. */
  heavyLock: HelperResults['system.heavy_lock']['state'] = 'free';
  /** What the daemon said of itself last, for the status file. */
  report: HelperParams['system.installation_report'] | null = null;
  power: HelperResults['system.power'] = { onMains: true, hasBattery: false, percent: null };
  /** Whether macOS gives the hold that keeps the Mac awake, and which one of the daemon's own stands now. */
  givesAwake = true;
  awake: HelperParams['system.keep_awake'] | null = null;
  readonly #o: FakeHelperOptions;
  readonly #stream: Duplex;
  readonly #answers = new Map<number, { resolve(v: Json): void; reject(e: Error): void }>();
  #text = '';
  #next = 1;
  #greeted = false;
  #hung = false;
  #drop = 0;

  constructor(o: FakeHelperOptions) {
    this.#o = o;
    this.memory = o.memory ?? new HostMemory();
    this.vault = o.vault ?? new FakeVault();
    this.stage = new FakeStage(this.vault);
    const [ours, theirs] = o.stream === undefined ? duplexPair() : [o.stream, null];
    this.#stream = ours;
    this.transport = streamTransport(() => {
      if (theirs === null) throw new Error('the other end is elsewhere');
      return theirs;
    });
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const identity = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url');
    this.secrets = new Map(Object.entries({ 'daemon.identity': identity, ...o.secrets }));
    ours.setEncoding('utf8');
    ours.on('error', () => undefined);
    ours.on('close', () => {
      this.awake = null;
      for (const asked of this.#answers.values()) asked.reject(new Gone());
      this.#answers.clear();
    });
    ours.on('data', (chunk: string) => {
      this.#text += chunk;
      for (let end = this.#text.indexOf('\n'); end >= 0; end = this.#text.indexOf('\n')) {
        const line = this.#text.slice(0, end);
        this.#text = this.#text.slice(end + 1);
        void this.#line(line);
      }
    });
  }

  /** The next `n` calls get no answer. */
  drop(n: number): void {
    this.#drop = n;
  }
  /** From now on, or until it is told otherwise, nothing is answered. */
  hang(on = true): void {
    this.#hung = on;
  }
  /** Ends the channel, as when Xinu Host is gone. */
  exit(): void {
    this.#stream.destroy();
  }
  /** Sends a line as it is. */
  raw(line: string): void {
    this.#stream.write(line);
  }

  /** What Xinu Host asks the daemon. */
  call<M extends HelperMethod>(method: M, params: HelperParams[M]): Promise<HelperResults[M]> {
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      if (this.#stream.destroyed) return reject(new Gone());
      this.#answers.set(id, { resolve: resolve as (v: Json) => void, reject });
      this.raw(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  async #line(line: string): Promise<void> {
    let message: Record<string, Json>;
    try {
      message = JSON.parse(line) as Record<string, Json>;
    } catch {
      return this.#refuse(null, new Refusal('invalid_argument', 'not JSON'));
    }
    const { id = null, method, params = {}, error, result = null } = message;
    if (method === undefined) {
      const waiting = this.#answers.get(id as number);
      this.#answers.delete(id as number);
      const data = (error as JsonObject | undefined)?.['data'];
      if (error === undefined) waiting?.resolve(result);
      else waiting?.reject(validateErrorBody(data) ? new Refusal(data.code, data.message) : new Error('no'));
      return;
    }
    this.calls.push({ method: str(method), params: /^(vault|cred)\./.test(str(method)) ? null : params });
    if (this.#hung) return;
    if (this.#drop > 0) {
      this.#drop -= 1;
      return;
    }
    try {
      const answer = await this.#answer(str(method), params);
      if (this.#o.delayMs !== undefined) await new Promise((resolve) => setTimeout(resolve, this.#o.delayMs));
      this.raw(`${JSON.stringify({ jsonrpc: '2.0', id, result: answer })}\n`);
    } catch (e) {
      if (e instanceof VaultRefusal) return this.#refuse(id, new Refusal(e.code, e.message));
      this.#refuse(id, e instanceof Refusal ? e : new Refusal('tool_failed', 'the fixture failed'));
    }
  }

  #refuse(id: Json, e: Refusal): void {
    const { code, message, details } = e;
    const data = {
      code,
      message,
      retryable: code === 'timeout',
      ...(details === undefined ? {} : { details }),
    };
    this.raw(`${JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message, data } })}\n`);
  }

  async #answer(name: string, params: Json): Promise<Json> {
    if (!Object.hasOwn(helperMethods, name)) throw new Refusal('unsupported', 'no such operation');
    const method = name as HelperMethod;
    if (helperMethods[method].from !== 'daemon') throw new Refusal('unsupported', 'no such operation');
    if (!helperMethods[method].params(params)) throw new Refusal('invalid_argument', 'a wrong argument');
    if (!this.#greeted && method !== 'system.health')
      throw new Refusal('conflict', 'the first call is system.health');
    this.#greeted = true;
    const namespace = name.slice(0, name.lastIndexOf('.'));
    if (
      !['cred', 'system', 'system.update', 'docs', 'media', 'vault', 'vm'].includes(namespace) &&
      !(namespace === 'backup' && this.#o.backup) &&
      this.#o.switches?.[namespace] !== true
    )
      throw new Refusal('permission_missing', `${namespace} is switched off`, { reason: 'switched_off' });
    const given = this.#o.fixtures[method];
    const fixture = typeof given === 'function' ? await given(params) : given;
    if (typeof fixture === 'object' && fixture !== null && !Array.isArray(fixture) && 'error' in fixture) {
      const { error, details } = fixture as { error: ErrorCode; details?: JsonObject };
      throw new Refusal(error, 'as the fixture says', details);
    }
    if (fixture !== undefined) return fixture;
    if (method === 'system.update.agree') {
      if (!this.agrees) throw new Refusal('approval_mismatch', 'that is not the build that was checked');
      return { ok: true };
    }
    if (method === 'system.update.state') return { state: 'none', updater: false, repository: '' };
    if (namespace === 'system') return this.#system(method, params);
    if (namespace === 'backup' && this.#o.backup !== undefined)
      return this.#backup(this.#o.backup, method, str((params as JsonObject)['name'] ?? params['prefix']));
    if (namespace === 'vault') return this.#vault(method, params);
    if (namespace === 'cred') return this.#stage(method, params);
    throw new Refusal('unsupported', `${name} is not in this build`);
  }

  #stage(method: HelperMethod, p: Json): Json {
    const as = <M extends HelperMethod>(): HelperParams[M] => p as unknown as HelperParams[M];
    try {
      if (method === 'cred.stage_begin') return { ...this.stage.begin(as<'cred.stage_begin'>()) };
      if (method === 'cred.stage_put') return this.stage.put(as<'cred.stage_put'>());
      if (method === 'cred.stage_seal') return { ...this.stage.seal(as<'cred.stage_seal'>()) };
      if (method === 'cred.release_for_fill')
        return this.stage.release(as<'cred.release_for_fill'>()) as unknown as Json;
      if (method === 'cred.stage_keep') return this.stage.keep(as<'cred.stage_keep'>()) as unknown as Json;
      if (method === 'cred.stage_drop') return this.stage.drop(as<'cred.stage_drop'>());
    } catch (e) {
      if (e instanceof StageRefusal) throw new Refusal(e.code, e.message);
      throw e;
    }
    throw new Refusal('unsupported', `${method} is not in this build`);
  }

  #vault(method: HelperMethod, p: Json): Json {
    try {
      if (method === 'vault.seal')
        return this.vault.seal(p as unknown as HelperParams['vault.seal']) as unknown as Json;
      if (method === 'vault.seal_more')
        return this.vault.sealMore(p as unknown as HelperParams['vault.seal_more']);
      if (method === 'vault.put_back')
        return this.vault.putBack(p as unknown as HelperParams['vault.put_back']);
      if (method === 'vault.settle')
        return this.vault.settle(p as unknown as HelperParams['vault.settle']) as unknown as Json;
      if (method === 'vault.keys')
        return this.vault.keys(p as unknown as HelperParams['vault.keys']) as unknown as Json;
      if (method === 'vault.let_in')
        return this.vault.letIn(p as unknown as HelperParams['vault.let_in']) as unknown as Json;
      if (method === 'vault.setup')
        return this.vault.setUp((p as unknown as HelperParams['vault.setup']).owner) as unknown as Json;
      if (method === 'vault.rekey')
        return this.vault.rekey((p as unknown as HelperParams['vault.rekey']).owner) as unknown as Json;
      if (method === 'vault.choose')
        return this.vault.choose(p as unknown as HelperParams['vault.choose']) as unknown as Json;
      const { releases } = this.vault;
      if (method === 'vault.offer')
        return releases.offer(p as unknown as HelperParams['vault.offer']) as unknown as Json;
      if (method === 'vault.release')
        return releases.release(p as unknown as HelperParams['vault.release']) as unknown as Json;
      if (method === 'vault.code')
        return releases.code(p as unknown as HelperParams['vault.code']) as unknown as Json;
      if (method === 'vault.scrub')
        return releases.scrub(p as unknown as HelperParams['vault.scrub']) as unknown as Json;
      if (method === 'vault.run_end') return releases.end(str((p as JsonObject)['run']));
      if (method === 'vault.forget') return this.vault.forget(str((p as JsonObject)['item']));
    } catch (e) {
      if (e instanceof VaultRefusal) throw new Refusal(e.code, e.message);
      throw e;
    }
    throw new Refusal('unsupported', `${method} is not in this build`);
  }

  #system(method: HelperMethod, p: JsonObject): Json | Promise<Json> {
    const name = str(p['name']);
    switch (method as string) {
      case 'system.health':
        return this.#health();
      case 'system.session_state':
        return { loggedIn: true, onConsole: true, locked: false, displayOn: true, ...this.#o.session };
      case 'system.file_place':
        if (!str(p['path']).startsWith('/')) throw new Refusal('invalid_argument', 'no whole path');
        return { shared: false, othersRead: false };
      case 'system.file_find': {
        // A Mac whose index is off. A test that needs more says so in its fixtures.
        const path = str(p['path']);
        const said = Array.isArray(p['words']) ? p['words'].length : 0;
        if (!path.startsWith('/') || (said === 0 && p['who'] === undefined))
          throw new Refusal('invalid_argument', 'nothing to look for');
        if (!existsSync(path)) throw new Refusal('not_found', 'there is no such folder');
        return { hits: [], covered: false, truncated: false };
      }
      case 'system.file_publish':
        try {
          swapFiles({
            path: str(p['path']),
            temporary: str(p['temporary']),
            replaces: p['replaces'] === true,
          });
        } catch (e) {
          throw e instanceof XinuError ? new Refusal(e.code, e.message) : e;
        }
        return { ok: true };
      case 'system.keep_awake':
        if (p['reason'] === 'service')
          this.awake =
            this.givesAwake && p['on'] === true ? (p as unknown as HelperParams['system.keep_awake']) : null;
        return { active: this.givesAwake && p['on'] === true };
      case 'system.record':
        return (this.hosted === null ? {} : { record: { ...this.hosted } }) as unknown as Json;
      case 'system.level':
        if (this.level === null) throw new Refusal('tool_failed', 'the level cannot be read');
        return { level: this.level };
      case 'system.operator_acts':
        return { acts: this.operatorActs.filter((a) => a.n > Number(p['after'])) } as unknown as Json;
      case 'system.heavy_lock': {
        if (this.heavyLock !== 'taken') this.heavyLock = p['on'] === true ? 'held' : 'free';
        return { state: this.heavyLock };
      }
      case 'system.installation_report':
        this.report = p as unknown as HelperParams['system.installation_report'];
        return { ok: true };
      case 'system.readiness':
        return { ...this.readiness };
      case 'system.power':
        return { ...this.power };
      case 'system.notify':
        return { shown: true };
      case 'system.secret_get': {
        if (!isSecret(name) || kindOf(name) === 'site')
          throw new Refusal('policy_blocked', 'not a name to read');
        if (this.#o.session?.locked === true && this.#o.session.loggedIn === false)
          throw new Refusal('host_locked', 'the Mac was not unlocked yet');
        const value = this.secrets.get(name);
        if (value === undefined) throw new Refusal('not_found', 'no such secret');
        return { value };
      }
      case 'system.secret_put':
        if (!isSecret(name) || name === 'daemon.identity' || kindOf(name) === 'site')
          throw new Refusal('policy_blocked', 'not a name to set');
        if (p['by'] !== undefined) {
          if (this.secrets.has(name)) throw new Refusal('conflict', 'there is one already');
          const by = this.memory.aside.get(str(p['by'])) ?? new Map<string, string>();
          this.memory.aside.set(str(p['by']), by.set(name, this.#entered(name, p['value'] ?? null)));
          return { stored: false };
        }
        this.secrets.set(name, this.#entered(name, p['value'] ?? null));
        return { stored: true };
      case 'system.secret_store':
        if (!isBundle(name)) throw new Refusal('policy_blocked', 'not a name to store');
        this.secrets.set(name, str(p['value']));
        return { stored: true };
      case 'system.secret_delete':
        if (!isSecret(name) || ['daemon.identity', 'backup.key', 'push.apns', 'errands.key'].includes(name))
          throw new Refusal('policy_blocked', 'not a name to delete');
        this.secrets.delete(name);
        return { deleted: true };
      case 'system.local_auth':
        return this.#agrees((p['purpose'] ?? {}) as JsonObject).then((ok) => ({ ok }));
      case 'system.link_admit':
        this.admitted = p as unknown as HelperParams['system.link_admit'];
        this.onAdmitted();
        return { ok: true };
      case 'system.house_trust': {
        const approvals = {
          epoch: this.memory.epoch,
          keys: [...this.memory.keys].flatMap(([id, k]) =>
            k.ended ? [] : [{ id, device: k.deviceId, pub: k.pub }],
          ),
        };
        const body = JSON.stringify({
          kind: 'house-trust-v1',
          deviceId: p['deviceId'],
          challenge: p['challenge'],
          approvals,
          network: Buffer.alloc(32, 7).toString('base64'),
        });
        return { body, signature: this.vault.signs.sign(body), hostPub: this.vault.signs.publicKey };
      }
      case 'system.network_mark':
        return this.network === null ? {} : { mark: { ...this.network } };
      case 'system.alarm_devices':
        this.alarms = (p as unknown as HelperParams['system.alarm_devices']).devices;
        return { ok: true };
      case 'system.link_dial': {
        const { offerId, link: to } = this.#offerOf(p);
        const isFirst = !this.#dialled.has(offerId);
        this.#dialled.add(offerId);
        const isListed = to !== undefined && this.admitted?.offered?.includes(to.id) === true;
        const link = isFirst && isListed ? this.reaches(to.id) : null;
        return (link === null ? {} : { link }) as unknown as Json;
      }
      case 'system.pairing_cancel':
        return { ok: true };
      case 'system.device_vouched':
        this.memory.vouch(str(p['deviceId']), this.secrets);
        return { ok: true };
      case 'system.device_revoked':
        this.memory.hear(method, p);
        return { removed: true };
      case 'system.key_retired':
        this.memory.hear(method, p);
        return { retired: true };
      case 'system.grant_revoked':
        this.memory.hear(method, p);
        return { recorded: true };
      case 'system.device_enrol':
        this.#offerOf(p);
        this.memory.hear(method, p);
        return { stored: true };
      case 'system.policy_known':
        return this.memory.known() as unknown as Json;
      case 'system.policy_seen':
        return { verdict: this.memory.seen(p as unknown as PolicyRule) };
      case 'system.policy_closed':
        return { verdict: this.memory.closed(p as unknown as PolicyClosed) };
      case 'system.policy_told':
        return {
          verdicts: this.memory.told((p as unknown as PolicyTold).told).map((verdict) => ({ verdict })),
        };
      default:
        throw new Refusal('unsupported', `${method} is not in this build`);
    }
  }

  /** As Xinu Host does it: between the outbox or the inbox of the daemon and the one folder, and no other path. */
  async #backup(at: { root: string; data: string }, method: string, name: string): Promise<Json> {
    const to = new FolderDestination({ root: at.root, dataDir: at.data });
    const own = (folder: string): string => join(at.data, 'backup', folder, name);
    try {
      if (method === 'backup.stat') return await to.stat();
      if (method === 'backup.list') return { files: await to.list(name) };
      if (method === 'backup.put') return { ...(await to.put(name, own('outbox'))) };
      if (method === 'backup.get') return { ...(await to.get(name, own('inbox'))) };
      await to.remove(name);
      return { ok: true };
    } catch (e) {
      throw e instanceof XinuError ? new Refusal(e.code, e.message, e.details) : e;
    }
  }

  /** The owner says yes. For a pairing the daemon hears it first, and its answer is the answer. */
  async #agrees(purpose: JsonObject): Promise<boolean> {
    await this.ownerThinks;
    if (purpose['kind'] !== 'pair') return true;
    const { body } = purpose['request'] as { body: string };
    const { approvePub } = JSON.parse(body) as { approvePub?: string };
    const pairingId = str(purpose['pairingId']);
    const keyId = approvePub === undefined ? {} : { keyId: keyIdOf(approvePub) };
    const { epoch } = await this.call('daemon.status', {});
    const { state } = await this.call('daemon.pairing_confirm', { pairingId, ...keyId });
    if (state === 'active' && approvePub !== undefined) {
      const deviceId = str(purpose['deviceId']);
      this.memory.trust({ keyId: keyIdOf(approvePub), pub: approvePub, deviceId }, epoch);
    }
    return state === 'active';
  }

  /** The offer of a new device, unless its key is that of one which was removed. */
  #offerOf(p: JsonObject): PairingOffer {
    const offer = p['offer'] as unknown as PairingOffer;
    if (this.memory.isStruckOff(offer.signPub)) throw new Refusal('device_revoked', 'the device was revoked');
    return offer;
  }

  #entered(name: string, value: Json): string {
    if (kindOf(name) !== 'connector') {
      if (typeof value !== 'string') throw new Refusal('invalid_argument', 'a secret is a text');
      return value;
    }
    const { entry, value: text, ...more } = (value ?? {}) as JsonObject;
    if (typeof entry !== 'string' || typeof text !== 'string' || Object.keys(more).length > 0)
      throw new Refusal('invalid_argument', 'an entry has a name and a text');
    const bundle = JSON.parse(this.secrets.get(name) ?? '{}') as JsonObject;
    const entered = (bundle['entered'] ?? {}) as JsonObject;
    return JSON.stringify({ ...bundle, entered: { ...entered, [entry]: text } });
  }

  #health(): Json {
    const { switches = {}, permissions = {} } = this.#o;
    return {
      ...{
        schemaVersion: PROTOCOL_VERSION,
        appVersion: this.#o.appVersion ?? '0.0.0',
        macosBuild: 'fake',
        bootTime: this.memory.bootTime,
        epoch: this.memory.epoch ?? 0,
      },
      namespaces: NAMESPACES.map((name) => ({
        ...{ name, switchOn: switches[name] === true },
        permission: permissions[name] ?? 'not_asked',
      })),
      ...{ posture: [], dates: [], loadPerCore: 0.1, freeDiskBytes: this.freeDisk },
      ...(this.macMemory === undefined ? {} : { memory: { ...this.macMemory } }),
      ...(this.freeOutside === undefined ? {} : { freeOutsideBytes: this.freeOutside }),
      ...(this.diskSize === undefined ? {} : { diskBytes: this.diskSize }),
      ...(this.volume === undefined ? {} : { volume: this.volume }),
    };
  }
}

export const startFakeHelper = (o: FakeHelperOptions): Promise<FakeHelper> =>
  Promise.resolve(new FakeHelper(o));
