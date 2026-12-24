import type { Json, JsonObject, KnownRule, PolicyKnown, PolicyRule, PolicyVerdict } from '@xinu/proto';
import {
  actionDigest,
  canonicalJson,
  parseSignedBody,
  sha256Hex,
  verifySignature,
} from '@xinu/proto/signing';

const DAY_MS = 24 * 60 * 60_000;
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

  known(): PolicyKnown {
    const rules = [...this.rules.values()].map((x) => ({
      ...{ kind: x.kind, key: x.key, epoch: x.epoch, revision: x.revision },
      ...{ digest: x.digest, removed: x.removed },
    }));
    return {
      rules: rules.sort((a, b) => (`${a.kind} ${a.key}` < `${b.kind} ${b.key}` ? -1 : 1)),
      ...{ grants: [...this.grants].sort(), devices: [...this.devices].sort() },
      keys: [...this.keys].flatMap(([id, k]) => (k.ended ? [id] : [])).sort(),
    };
  }

  seen(rule: PolicyRule, now = Date.now()): PolicyVerdict['verdict'] {
    const s = this.#signed(rule);
    const own = this.epoch;
    if (own === null || s === null || s.epoch < own || s.epoch > Math.max(own, now / 1000 + 86_400))
      return 'refused';
    if (rule.kind === 'limit' && rule.key.startsWith('run:') && s.expiresAt < now - 30 * DAY_MS)
      return 'refused';
    const name = `${rule.kind} ${rule.key}`;
    const before = this.rules.get(name);
    if (before?.digest === s.digest) return 'current';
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
    return 'current';
  }

  #signed(
    rule: PolicyRule,
  ): { epoch: number; revision: number | null; expiresAt: number; digest: string } | null {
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
      if (diff === undefined || rule.kind === 'limit' || !says(diff, rule)) return null;
      if (b.kind === 'policy') return b.diffDigest === sha256Hex(diff) ? made(b.policyVersion + 1) : null;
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
