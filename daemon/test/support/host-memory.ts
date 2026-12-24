import type {
  Json,
  JsonObject,
  KnownRule,
  PolicyClosed,
  PolicyKnown,
  PolicyRule,
  PolicyVerdict,
  RefusedForGood,
} from '@xinu/proto';
import {
  actionDigest,
  canonicalJson,
  parseSignedBody,
  sha256Hex,
  verifySignature,
} from '@xinu/proto/signing';

const DAY_MS = 24 * 60 * 60_000;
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
}

/** What Xinu Host remembers of keys, grants and rules, as `HelperState.swift` and `PolicyRules.swift` do. It outlives a daemon. */
export class HostMemory {
  epoch: number | null = null;
  readonly keys = new Map<string, Key>();
  readonly devices = new Set<string>();
  readonly grants = new Set<string>();
  readonly rules = new Map<string, Newest>();
  /** The folders that were closed and the refusals for good, by kind and id. */
  readonly closedOnes = new Map<string, { at: number; value?: RefusedForGood }>();
  /** False: an older version of Xinu Host has dropped what was kept of the rules. */
  remembers = true;
  now: () => number = Date.now;

  /** The owner has confirmed this key at the Mac. */
  trust(k: { keyId: string; pub: string; deviceId: string }, epoch = 1): void {
    this.epoch ??= epoch;
    if (!this.keys.has(k.keyId)) this.keys.set(k.keyId, { pub: k.pub, deviceId: k.deviceId, ended: false });
  }
  endKey(keyId: string): void {
    this.keys.set(keyId, { pub: '', deviceId: '', ...this.keys.get(keyId), ended: true });
  }
  endDevice(deviceId: string, keyIds: readonly string[]): void {
    this.devices.add(deviceId);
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
      ...{ kind: x.kind, key: x.key, epoch: x.epoch, revision: x.revision },
      ...{ digest: x.digest, removed: x.removed },
      ...(x.closed === undefined ? {} : { closed: x.closed }),
    }));
    const closed = [...this.closedOnes].sort(([a], [b]) => (a < b ? -1 : 1));
    return {
      remembers: this.remembers || this.keys.size === 0,
      closed: closed.map(([name, { value }]) => ({
        kind: name.startsWith('folder ') ? 'folder' : 'denial',
        key: name.slice(name.indexOf(' ') + 1),
        ...(value === undefined ? {} : { value }),
      })),
      rules: rules.sort((a, b) => (`${a.kind} ${a.key}` < `${b.kind} ${b.key}` ? -1 : 1)),
      ...{ grants: [...this.grants].sort(), devices: [...this.devices].sort() },
      keys: [...this.keys].flatMap(([id, k]) => (k.ended ? [id] : [])).sort(),
    };
  }

  closed({ kind, key, value }: PolicyClosed): Verdict {
    const name = `${kind} ${key}`;
    if (kind === 'folder' || kind === 'denial') {
      if (this.closedOnes.has(name)) return 'current';
      if (this.closedOnes.size >= MOST_CLOSED || (kind === 'denial' && value === undefined)) return 'refused';
      this.closedOnes.set(name, {
        at: this.now(),
        ...(kind === 'denial' && value !== undefined ? { value } : {}),
      });
      this.remembers = true;
      return 'current';
    }
    const rule = this.rules.get(name);
    if (kind === 'bot_permission' && key.endsWith('.*')) {
      for (const [n, x] of this.rules)
        if (!x.removed && n.startsWith(name.slice(0, -1))) this.rules.set(n, { ...x, closed: 'bot' });
    } else if (rule !== undefined)
      this.rules.set(name, { ...rule, removed: false, closed: rule.closed ?? 'rule' });
    else {
      if ([...this.rules.values()].filter((x) => x.digest === '').length >= MOST_CLOSED) return 'refused';
      this.rules.set(name, {
        ...{ kind, key, epoch: this.epoch ?? 0, revision: 0, digest: '', removed: false },
        ...{ closed: 'rule', begun: new Map() },
      });
    }
    this.remembers = true;
    return 'current';
  }

  seen(rule: PolicyRule, now = this.now()): Verdict {
    const s = this.#signed(rule);
    const own = this.epoch;
    if (own === null || s === null || s.epoch < own || s.epoch > Math.max(own, now / 1000 + 86_400))
      return 'refused';
    if (!this.#isInRange(rule, s, now)) return 'refused';
    const name = `${rule.kind} ${rule.key}`;
    if (rule.kind === 'denial') {
      this.closedOnes.delete(name);
      return 'current';
    }
    const before = this.rules.get(name);
    if (before?.digest === s.digest) return before.closed === undefined ? 'current' : 'old';
    const isSameEpoch = before?.epoch === s.epoch;
    const limit = now - DAY_MS;
    const begun = new Map([...(isSameEpoch ? before.begun : [])].filter(([, end]) => end > limit));
    let revision = s.revision ?? 0;
    if (before !== undefined && s.epoch < before.epoch) return 'old';
    if (before !== undefined && isSameEpoch) {
      if (s.revision === null) {
        if (begun.has(s.digest) || s.expiresAt <= limit) return 'old';
        revision = before.revision;
      } else if (revision <= before.revision) return 'old';
    }
    if (s.revision === null) begun.set(s.digest, s.expiresAt);
    this.rules.set(name, {
      ...{ kind: rule.kind, key: rule.key, epoch: s.epoch, revision, digest: s.digest },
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
    const newest = Math.max(0, ...known.map((x) => x.revision));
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
    if (key === undefined || key.ended || this.devices.has(key.deviceId)) return null;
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

  /** What the calls `system.*` tell of trust, by their names. */
  hear(method: string, p: JsonObject): void {
    const list = (v: Json | undefined): string[] => (Array.isArray(v) ? v.map(String) : []);
    const text = (name: string): string => {
      const v = p[name];
      return typeof v === 'string' ? v : '';
    };
    if (method === 'system.grant_revoked') this.grants.add(text('grantId'));
    else if (method === 'system.key_retired') this.endKey(text('keyId'));
    else if (method === 'system.device_revoked') this.endDevice(text('deviceId'), list(p['keyIds']));
    else if (method === 'system.device_enrol') {
      const { approvePub } = p['offer'] as { approvePub?: string };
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
