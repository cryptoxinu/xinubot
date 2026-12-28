import { randomBytes } from 'node:crypto';
import type { ErrorCode, HelperParams, HelperResults, VaultSealed } from '@xinu/proto';
import { parseSignedBody } from '@xinu/proto/signing';
import type { FakeVault } from './fake-vault.ts';

type P = HelperParams;
type Stage = P['cred.stage_begin'] & {
  values: Map<string, string>;
  token: string | null;
  isToKeep: boolean;
  kept: { op: string; sealed: VaultSealed } | null;
};

export class StageRefusal extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode) {
    super('the stage refuses');
    this.code = code;
  }
}

/** The stage of Xinu Host as `LoginDesk.swift` has it, but for the check of the signature itself. */
export class FakeStage {
  readonly stages = new Map<string, Stage>();
  /** The attempts whose login was given out, and how many codes went after it. */
  readonly #given = new Map<string, number>();

  begin(p: P['cred.stage_begin']): HelperResults['cred.stage_begin'] {
    for (const [id, s] of this.stages)
      if (s.account === p.account && (s.from === 'code') === (p.from === 'code')) this.stages.delete(id);
    if (this.stages.size >= 4) throw new StageRefusal('conflict');
    const stageId = randomBytes(16).toString('base64url');
    this.stages.set(stageId, { ...p, values: new Map(), token: null, isToKeep: false, kept: null });
    return { stageId };
  }
  #of(id: string): Stage {
    const s = this.stages.get(id);
    if (s === undefined) throw new StageRefusal('not_found');
    return s;
  }
  /** What was given out and waits to be kept gives nothing more, and it stays. */
  #waiting(id: string): Stage {
    const s = this.#of(id);
    if (s.isToKeep) throw new StageRefusal('not_found');
    return s;
  }
  put({ stageId, field, value }: P['cred.stage_put']): { ok: true } {
    const s = this.#waiting(stageId);
    const size = Buffer.byteLength(value);
    if (s.token !== null || !s.fields.includes(field) || size === 0 || size > 1024) {
      this.stages.delete(stageId);
      throw new StageRefusal('invalid_argument');
    }
    s.values.set(field, value);
    return { ok: true };
  }
  seal({ stageId }: P['cred.stage_seal']): HelperResults['cred.stage_seal'] {
    const s = this.#of(stageId);
    if (s.values.size < s.fields.length) throw new StageRefusal('conflict');
    s.token ??= randomBytes(32).toString('base64url');
    return { token: s.token };
  }
  release({ stageId, authority }: P['cred.release_for_fill']): HelperResults['cred.release_for_fill'] {
    const s = this.#waiting(stageId);
    this.stages.delete(stageId);
    const body = parseSignedBody(authority.body, ['site_fill']);
    const fits =
      body.deviceId === s.deviceId &&
      body.account === s.account &&
      body.address === s.address &&
      body.attempt === s.attempt;
    const isDue =
      s.from === 'code' ? s.token !== null && (this.#given.get(s.attempt) ?? 3) < 3 : s.token === body.token;
    if (!fits || !isDue) throw new StageRefusal('approval_mismatch');
    this.#given.set(s.attempt, s.from === 'code' ? (this.#given.get(s.attempt) ?? 0) + 1 : 0);
    if (body.keep && s.from !== 'code') this.stages.set(stageId, { ...s, isToKeep: true });
    return { fields: s.fields.map((name) => ({ name, value: s.values.get(name) ?? '' })) };
  }
  /** `vault`: that of the same helper. The first answer stays the answer, for the operation that got it. */
  keep({ stageId, op, item, known, ownerPub }: P['cred.stage_keep'], vault: FakeVault): VaultSealed {
    const s = this.#of(stageId);
    if (!s.isToKeep) throw new StageRefusal('not_found');
    if (s.kept !== null) {
      if (s.kept.op !== op) throw new StageRefusal('conflict');
      return s.kept.sealed;
    }
    const fields = s.fields.map((name) => ({
      ...{ name: name === 'username' ? 'user' : name, secret: name !== 'username' },
      value: s.values.get(name) ?? '',
    }));
    const { items } = vault.seal({
      ...{ op, space: s.space, ...(ownerPub === undefined ? {} : { ownerPub }) },
      items: [{ item, kind: 'login', fields, said: [], known: known === undefined ? [] : [known] }],
    });
    const [sealed] = items;
    if (sealed === undefined) throw new StageRefusal('tool_failed');
    s.kept = { op, sealed };
    return sealed;
  }
  drop({ stageId }: P['cred.stage_drop']): { ok: true } {
    this.stages.delete(stageId);
    return { ok: true };
  }
}
