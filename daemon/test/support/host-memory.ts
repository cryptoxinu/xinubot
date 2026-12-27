import type {
  Json,
  JsonObject,
  KnownRule,
  PolicyClosed,
  PolicyKnown,
  PolicyRule,
  PolicyVerdict,
  RefusedForGood,
  SignedEarlier,
  ToldRule,
} from '@xinu/proto';
import {
  actionDigest,
  canonicalJson,
  parseSignedBody,
  sha256Hex,
  verifySignature,
} from '@xinu/proto/signing';

const DAY_MS = 24 * 60 * 60_000;
/** How long a text without a version is kept in mind that the daemon only names. */
const NAMED_MS = 30 * DAY_MS;
const EPOCH_SKEW = 86_400;
const LIMIT_AHEAD_MS = 15 * 60_000;
const TOP_VERSION = 2 ** 40;
const VERSION_LEAP = 2 ** 20;
const MOST_CLOSED = 2000;
type Verdict = PolicyVerdict['verdict'];
interface Signed {
  epoch: number;
  revision: number | null;
  expiresAt: number;
  digest: string;
}
interface Key {
  pub: string;
  deviceId: string;
  ended: boolean;
}
interface Newest extends KnownRule {
  begun: Map<string, number>;
  /** Nothing up to it is newer, as the daemon said when it took something away. `revision` is what the owner signed. */
  floor?: number;
}
const topOf = (x: Newest): number => Math.max(x.revision, x.floor ?? 0);
const order = (a: string, b: string): number => (a < b ? -1 : Number(a > b));

/** Whether the owner signed this rule after all that the daemon says was signed `earlier`. */
function isAfter(rule: Newest, earlier: SignedEarlier | undefined): boolean {
  if (earlier === undefined || rule.digest === '' || earlier.bodies.includes(rule.digest)) return false;
  if (rule.epoch !== earlier.epoch) return rule.epoch > earlier.epoch;
  return (
    rule.revision > earlier.revision || (rule.begun.has(rule.digest) && rule.revision === earlier.revision)
  );
}

/** What Xinu Host remembers of keys, grants and rules, as `HelperState.swift` and `PolicyRules.swift` do. It outlives a daemon. */
export class HostMemory {
  epoch: number | null = null;
  readonly keys = new Map<string, Key>();
  readonly devices = new Set<string>();
  /** Those that came in through another device, until the owner has said that they are theirs. */
  readonly #asked = new Set<string>();
  /** The keys that sign requests: of each device that came through another one, and of those that were removed. */
  readonly #signers = new Map<string, string>();
  readonly #struckOff = new Set<string>();
  /** What such a device gave, by its id. */
  readonly aside = new Map<string, Map<string, string>>();
  readonly grants = new Set<string>();
  readonly rules = new Map<string, Newest>();
  /** The folders that were closed and the refusals for good, by kind and id. */
  readonly closedOnes = new Map<string, { at: number; value?: RefusedForGood; path?: string }>();
  /** False: an older version of Xinu Host has dropped what was kept of the rules. */
  remembers = true;
  /** When the Mac started, in milliseconds. 0: this Xinu Host does not say it. */
  bootTime = 0;
  now: () => number = Date.now;

  /** All of it as one value, for a Mac that is kept in a file. `from` reads it. */
  kept(): JsonObject {
    return {
      ...{ epoch: this.epoch, remembers: this.remembers, bootTime: this.bootTime, asked: [...this.#asked] },
      ...{ devices: [...this.devices], grants: [...this.grants] },
      keys: [...this.keys] as unknown as Json,
      aside: [...this.aside].map(([id, given]) => [id, [...given]]),
      rules: [...this.rules].map(([name, x]) => [name, { ...x, begun: [...x.begun] }]),
      closedOnes: [...this.closedOnes] as unknown as Json,
    };
  }
  static from(kept: JsonObject): HostMemory {
    const list = <T>(name: string): T[] => kept[name] as unknown as T[];
    const m = new HostMemory();
    m.epoch = kept['epoch'] as number | null;
    m.remembers = kept['remembers'] === true;
    m.bootTime = Number(kept['bootTime'] ?? 0);
    for (const id of list<string>('asked')) m.#asked.add(id);
    for (const id of list<string>('devices')) m.devices.add(id);
    for (const id of list<string>('grants')) m.grants.add(id);
    for (const [id, key] of list<[string, Key]>('keys')) m.keys.set(id, key);
    for (const [id, given] of list<[string, [string, string][]]>('aside')) m.aside.set(id, new Map(given));
    for (const [name, x] of list<[string, Omit<Newest, 'begun'> & { begun: [string, number][] }]>('rules'))
      m.rules.set(name, { ...x, begun: new Map(x.begun) });
    for (const [name, x] of list<[string, { at: number; value?: RefusedForGood }]>('closedOnes'))
      m.closedOnes.set(name, x);
    return m;
  }

  /** The owner has confirmed this key at the Mac. */
  trust(k: { keyId: string; pub: string; deviceId: string }, epoch = 1): void {
    this.epoch ??= epoch;
    if (!this.keys.has(k.keyId)) this.keys.set(k.keyId, { pub: k.pub, deviceId: k.deviceId, ended: false });
  }
  isAsked = (deviceId: string): boolean => this.#asked.has(deviceId);
  /** What waited aside is released where nothing has taken its place meanwhile. */
  vouch(deviceId: string, secrets: Map<string, string>): void {
    for (const [name, value] of this.aside.get(deviceId) ?? [])
      if (!secrets.has(name)) secrets.set(name, value);
    this.aside.delete(deviceId);
    this.#asked.delete(deviceId);
  }
  endKey(keyId: string): void {
    this.keys.set(keyId, { pub: '', deviceId: '', ...this.keys.get(keyId), ended: true });
  }
  endDevice(deviceId: string, keyIds: readonly string[]): void {
    this.devices.add(deviceId);
    this.#asked.delete(deviceId);
    this.aside.delete(deviceId);
    for (const [id, k] of this.keys) if (k.deviceId === deviceId) this.endKey(id);
    for (const id of keyIds) this.endKey(id);
  }

  /** An older version of Xinu Host has written the state, which knows nothing of rules. */
  forget(): void {
    this.rules.clear();
    this.closedOnes.clear();
    this.remembers = false;
  }

  known(): PolicyKnown {
    const rules = [...this.rules.values()].map((x) => ({
      ...{ kind: x.kind, key: x.key, epoch: x.epoch, revision: topOf(x) },
      ...{ digest: x.digest, removed: x.removed },
      ...(x.closed === undefined ? {} : { closed: x.closed }),
    }));
    const closed = [...this.closedOnes].sort(([a], [b]) => (a < b ? -1 : 1));
    return {
      remembers: this.remembers || this.keys.size === 0,
      closed: closed.map(([name, { value, path }]) => ({
        kind: name.startsWith('folder ') ? 'folder' : 'denial',
        key: name.slice(name.indexOf(' ') + 1),
        ...(value === undefined ? {} : { value }),
        ...(path === undefined ? {} : { path }),
      })),
      rules: rules.sort((a, b) => (`${a.kind} ${a.key}` < `${b.kind} ${b.key}` ? -1 : 1)),
      ...{ grants: [...this.grants].sort(), devices: [...this.devices].sort() },
      keys: [...this.keys].flatMap(([id, k]) => (k.ended ? [id] : [])).sort(),
    };
  }

  closed({ kind, key, value, path, earlier }: PolicyClosed): Verdict {
    const name = `${kind} ${key}`;
    if (kind === 'folder' || kind === 'denial') {
      const one = this.closedOnes.get(name);
      if (one !== undefined) {
        if (kind === 'folder' && path !== undefined) one.path ??= path;
        return 'current';
      }
      if (this.closedOnes.size >= MOST_CLOSED || (kind === 'denial' && value === undefined)) return 'refused';
      this.closedOnes.set(name, {
        at: this.now(),
        ...(kind === 'denial' && value !== undefined ? { value } : {}),
        ...(kind === 'folder' && path !== undefined ? { path } : {}),
      });
      this.remembers = true;
      return 'current';
    }
    this.remembers = true;
    const isBot = kind === 'bot_permission' && key.endsWith('.*');
    if (isBot) {
      for (const [n, x] of this.rules)
        if (!x.removed && n.startsWith(name.slice(0, -1)) && !isAfter(x, earlier))
          this.rules.set(n, { ...x, closed: 'bot' });
      if (earlier === undefined) return 'current';
    }
    const rule = this.rules.get(name);
    const isFull = [...this.rules.values()].filter((x) => x.digest === '').length >= MOST_CLOSED;
    if (rule === undefined && isFull) return 'refused';
    const now: Newest = rule ?? {
      ...{ kind, key, epoch: this.epoch ?? 0, revision: 0, digest: '', removed: false, begun: new Map() },
    };
    const closed = now.closed ?? (isBot ? 'bot' : 'rule');
    const isLate = isAfter(now, earlier);
    this.rules.set(name, {
      ...this.#after(now, earlier),
      ...(isLate ? {} : { removed: isBot, closed }),
    });
    return 'current';
  }

  /** The same rule, with nothing before it that the daemon says was signed earlier. */
  #after(rule: Newest, earlier: SignedEarlier | undefined): Newest {
    const begun = this.#named(rule.begun, earlier?.bodies ?? []);
    const e = this.#numbers(rule.kind, earlier);
    if (e === null || e.epoch < rule.epoch) return { ...rule, begun };
    const same = e.epoch === rule.epoch ? rule : { ...rule, epoch: e.epoch, revision: 0, floor: 0 };
    return { ...same, floor: Math.max(same.floor ?? 0, e.revision), begun };
  }
  /** Held to what can be true: under an epoch in which the owner signed something, and no version that leaps. */
  #numbers(
    kind: string,
    earlier: SignedEarlier | undefined,
    signs = 0,
  ): { epoch: number; revision: number } | null {
    const [own, now] = [this.epoch, this.now()];
    if (earlier === undefined || own === null) return null;
    const { epoch, revision } = earlier;
    const signed = [...this.rules.values()].filter((x) => x.digest !== '');
    if (epoch < own || epoch > Math.max(own, signs, ...signed.map((x) => x.epoch))) return null;
    const its = signed.filter((x) => x.kind !== 'limit' && x.epoch === epoch);
    const newest = Math.max(0, ...its.map((x) => x.revision));
    const most = kind === 'limit' ? now + LIMIT_AHEAD_MS : Math.min(TOP_VERSION, newest + VERSION_LEAP);
    return { epoch, revision: Math.min(revision, most) };
  }
  #named(begun: ReadonlyMap<string, number>, bodies: readonly string[]): Map<string, number> {
    const rules = [...this.rules];
    const all = new Map(begun);
    const missing = new Set(bodies.filter((x) => !begun.has(x))).size;
    let room = MOST_CLOSED - rules.reduce((n, [, x]) => n + x.begun.size, 0);
    if (room < missing) {
      const limit = this.now() - DAY_MS;
      const ended = rules.flatMap(([name, x]) =>
        [...x.begun].flatMap(([digest, end]) =>
          end <= limit && digest !== x.digest ? [{ name, digest, end }] : [],
        ),
      );
      ended.sort((a, b) => a.end - b.end || order(a.name, b.name) || order(a.digest, b.digest));
      for (const { name, digest } of ended.slice(0, missing - room)) {
        this.rules.get(name)?.begun.delete(digest);
        all.delete(digest);
        room += 1;
      }
    }
    for (const digest of bodies) if (!all.has(digest) && room-- > 0) all.set(digest, this.now() + NAMED_MS);
    return all;
  }

  /** What the health check of Xinu Host forgets: raises of runs that are long over, and names that have ended. */
  prune(): void {
    const now = this.now();
    for (const [name, x] of this.rules) {
      const begun = new Map(
        [...x.begun].filter(([digest, end]) => end > now - DAY_MS || digest === x.digest),
      );
      if (name.startsWith('limit run:') && topOf(x) < now - NAMED_MS && begun.size === 0)
        this.rules.delete(name);
      else if (x.closed === undefined) this.rules.set(name, { ...x, begun });
    }
  }

  /** Many at once, in their order. */
  told(all: readonly ToldRule[]): Verdict[] {
    return all.map(({ seen, closed }) => {
      if ((seen === undefined) === (closed === undefined)) return 'refused';
      return seen === undefined ? this.closed(closed as PolicyClosed) : this.seen(seen);
    });
  }

  seen(rule: PolicyRule, now = this.now()): Verdict {
    const s = this.#signed(rule);
    const own = this.epoch;
    if (own === null || s === null || s.epoch < own || s.epoch > Math.max(own, now / 1000 + EPOCH_SKEW))
      return 'refused';
    if (!this.#isInRange(rule, s, now)) return 'refused';
    const name = `${rule.kind} ${rule.key}`;
    if (rule.kind === 'denial') {
      this.closedOnes.delete(name);
      return 'current';
    }
    const before = this.rules.get(name);
    if (before?.digest === s.digest) return before.closed === undefined ? 'current' : 'old';
    const gone =
      rule.kind === 'bot_permission'
        ? this.rules.get(`${rule.kind} ${rule.key.split('.', 1)[0] ?? ''}.*`)
        : undefined;
    const all = [before, gone].filter((x) => x !== undefined);
    const limit = now - DAY_MS;
    const isNamed = all.some((x) => {
      const end = x.begun.get(s.digest);
      return end !== undefined && (x.closed !== undefined || end > limit);
    });
    if (isNamed || all.some((x) => s.epoch < x.epoch)) return 'old';
    const same = all.filter((x) => x.epoch === s.epoch);
    const top = Math.max(0, ...same.map(topOf));
    if (same.length > 0 && (s.revision === null ? s.expiresAt <= limit : s.revision <= top)) return 'old';
    const e = this.#numbers(rule.kind, rule.earlier, s.epoch);
    const kept = new Map([...(before?.begun ?? [])].filter(([, end]) => end > limit));
    const begun = this.#named(kept, rule.earlier?.bodies ?? []);
    if (s.revision === null) begun.set(s.digest, s.expiresAt);
    this.rules.set(name, {
      ...{ kind: rule.kind, key: rule.key, epoch: s.epoch, digest: s.digest },
      revision: s.revision ?? Math.max(top, e?.epoch === s.epoch ? e.revision : 0),
      ...{ removed: rule.value === null, begun },
    });
    this.remembers = true;
    return 'current';
  }

  #isInRange({ kind, key }: PolicyRule, s: Signed, now: number): boolean {
    if (kind === 'limit')
      return (
        s.expiresAt <= now + LIMIT_AHEAD_MS && !(key.startsWith('run:') && s.expiresAt < now - 30 * DAY_MS)
      );
    if (kind === 'denial') return s.expiresAt >= (this.closedOnes.get(`denial ${key}`)?.at ?? 0);
    const known = [...this.rules.values()].filter((x) => x.kind !== 'limit' && x.epoch === s.epoch);
    const newest = Math.max(0, ...known.map(topOf));
    return (s.revision ?? 0) <= Math.min(TOP_VERSION, newest + VERSION_LEAP);
  }

  /** Whether the text takes this refusal back, in the words that the owner reads. One not known holds nobody back. */
  #lifts(diff: string, { key, value }: PolicyRule): boolean {
    if (value !== null) return false;
    const one = this.closedOnes.get(`denial ${key}`)?.value;
    if (one === undefined) return true;
    const begin = `No longer "Never": ${one.bot ?? 'every bot'} may ask again for ${one.tool}.${one.operation} to `;
    const end = ' (loosens)';
    return diff.split('\n').some((line) => {
      if (!line.startsWith(begin) || !line.endsWith(end) || line.length < begin.length + end.length)
        return false;
      const whom = line.slice(begin.length, -end.length);
      return (
        whom === `someone whose details are gone (${key})` ||
        sha256Hex(`${key}\n${whom}`) === one.subjectSha256
      );
    });
  }

  #signed(rule: PolicyRule): Signed | null {
    const { body: text, keyId, signature } = rule.signed;
    const key = this.keys.get(keyId);
    if (key === undefined || key.ended || this.devices.has(key.deviceId) || this.isAsked(key.deviceId))
      return null;
    if (!verifySignature(text, signature, key.pub)) return null;
    try {
      const b = parseSignedBody(text, ['policy', 'limit', 'proposal', 'approval']);
      if (b.deviceId !== key.deviceId) return null;
      const made = (revision: number | null) => ({
        ...{ epoch: b.epoch, revision, expiresAt: b.expiresAt, digest: sha256Hex(text) },
      });
      if (b.kind === 'limit') {
        const name = b.runId === undefined ? b.limit : `run:${b.runId}`;
        const isIt = canonicalJson(rule.value) === canonicalJson({ ceilingMicro: b.ceilingMicro });
        return rule.kind === 'limit' && name === rule.key && isIt ? made(b.expiresAt) : null;
      }
      const { diff } = rule;
      if (diff === undefined || rule.kind === 'limit') return null;
      if (!(rule.kind === 'denial' && b.kind === 'policy' ? this.#lifts(diff, rule) : says(diff, rule)))
        return null;
      if (b.kind === 'policy')
        return b.diffDigest === sha256Hex(diff) && b.policyVersion < TOP_VERSION
          ? made(b.policyVersion + 1)
          : null;
      const isSkill = rule.kind === 'thing_setting' && rule.key.startsWith('skill:');
      const isBot =
        rule.kind === 'bot_permission' && diff.startsWith(`A new bot: ${rule.key.split('.', 1)[0] ?? ''}\n`);
      if (rule.value === null || (!isSkill && !isBot)) return null;
      if (b.kind === 'proposal') return b.diffDigest === sha256Hex(diff) ? made(null) : null;
      const { action } = rule;
      const isMade =
        isBot &&
        action?.tool === 'bot_admin' &&
        action.operation === 'create' &&
        action.payloadSha256 === sha256Hex(diff) &&
        b.decision !== 'never' &&
        b.digest === actionDigest(action);
      return isMade ? made(null) : null;
    } catch {
      return null;
    }
  }

  /** Whether a device with this key was enrolled through another one and then removed. It never comes back with it. */
  isStruckOff(signPub: string): boolean {
    return this.#struckOff.has(signPub);
  }

  /** What the calls `system.*` tell of trust, by their names. */
  hear(method: string, p: JsonObject): void {
    const list = (v: Json | undefined): string[] => (Array.isArray(v) ? v.map(String) : []);
    const text = (name: string): string => {
      const v = p[name];
      return typeof v === 'string' ? v : '';
    };
    if (method === 'system.grant_revoked') this.grants.add(text('grantId'));
    else if (method === 'system.key_retired') this.endKey(text('keyId'));
    else if (method === 'system.device_revoked') {
      this.endDevice(text('deviceId'), list(p['keyIds']));
      this.#struckOff.add(this.#signers.get(text('deviceId')) ?? '');
    } else if (method === 'system.device_enrol') {
      const { approvePub, signPub } = p['offer'] as { approvePub?: string; signPub: string };
      this.#signers.set(text('deviceId'), signPub);
      // Said again it is no new enrolment.
      if (!this.keys.has(text('keyId'))) this.#asked.add(text('deviceId'));
      if (approvePub !== undefined)
        this.trust({ keyId: text('keyId'), pub: approvePub, deviceId: text('deviceId') });
    }
  }
}

function says(diff: string, { kind, key, value }: PolicyRule): boolean {
  const shown = value === null ? 'not set' : canonicalJson(value);
  return diff
    .split('\n')
    .map((line) => (line.endsWith(' (loosens)') ? line.slice(0, -' (loosens)'.length) : line))
    .some((line) => line.startsWith(`${kind} ${key}: `) && line.endsWith(` -> ${shown}`));
}
