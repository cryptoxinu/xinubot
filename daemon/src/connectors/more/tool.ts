import type { Json, JsonObject } from '@xinu/proto';
import { registerConnection } from '../../connections/registry.ts';
import type { ConnectionDescriptor, Credentials } from '../../connections/types.ts';
import { EffectNotApplied } from '../../engine/types.ts';
import type { Host } from '../../host.ts';
import { sameJson } from '../../policy/case.ts';
import { registerFacts, registerFloor, signature } from '../../policy/index.ts';
import { readAnswer, readLabels } from '../../tools/account-answers.ts';
import { requireGoing } from '../../tools/limits.ts';
import { argsText } from '../../tools/schema.ts';
import type { Operation, Tool } from '../../tools/types.ts';
import { registerAccountTool } from '../../web/accounts.ts';
import { isObject } from '../shared/api-reader.ts';
import { masker } from '../shared/mask.ts';
import { connected } from './account.ts';

export const word = { type: 'string', minLength: 1, maxLength: 256 };
export const text = { type: 'string', minLength: 1, maxLength: 16000 };
export const item = { ...word, pattern: '^[a-zA-Z0-9_-]+$' };
export function operation(
  effect: 'read' | 'external_effect',
  properties: JsonObject,
  required: string[],
): Operation {
  return {
    effect,
    labels: 'per_result',
    schema: {
      type: 'object',
      properties: { account: word, ...properties },
      required: ['account', ...required],
      additionalProperties: false,
    },
  };
}
export interface App {
  descriptor: ConnectionDescriptor;
  description: string;
  operations: Record<string, Operation>;
  details?(op: string, args: Record<string, string>, run: string): JsonObject;
  call(op: string, args: Record<string, string>, c: Credentials, run: string): Promise<Json>;
}
export function bring(h: Host, app: App): void {
  const { descriptor, operations, description } = app;
  const name = descriptor.id;
  registerConnection(descriptor);
  registerFacts(name, '*', []);
  registerAccountTool(name, name);
  for (const [op, spec] of Object.entries(operations)) {
    if (spec.effect === 'external_effect' && (name === 'chrome_tab' || name === 'trello' || op === 'change'))
      registerFloor(name, op, null, () => [signature('always_ask')]);
  }
  const tool: Tool = {
    name,
    description,
    operations,
    load: 'deferred',
    localSummary: description.slice(0, 100),
    summary: () => 'Working in ' + descriptor.name,
    facts(op, raw, ctx) {
      const a = raw as Record<string, string>;
      const account = String(a['account']);
      const { signIn, label } = h.store.readTx((r) => connected(r, name, account, ctx.space));
      return Promise.resolve({
        account,
        subject: { kind: 'account', account },
        machine: 'host',
        risks: [],
        target: { ...a, account, signIn, label, ...app.details?.(op, a, ctx.runId) },
        payload: Buffer.from(argsText(a)),
      });
    },
    async run(op, raw, ctx) {
      requireGoing(ctx);
      const a = raw as Record<string, string>;
      const account = String(a['account']);
      const { signIn, label } = h.store.readTx((r) => connected(r, name, account, ctx.space));
      const writes = operations[op]?.effect === 'external_effect';
      if (
        writes &&
        (!ctx.approved ||
          !sameJson(ctx.approved.target, {
            ...a,
            account,
            signIn,
            label,
            ...app.details?.(op, a, ctx.runId),
          }) ||
          !Buffer.from(argsText(a)).equals(ctx.approved.payload))
      )
        throw new EffectNotApplied('Choose the current account and item.');
      const result = await h.port('connections').use(
        account,
        ctx.space,
        async (c, signal) => {
          requireGoing(ctx);
          const answer = await app.call(op, a, c, ctx.runId);
          signal.throwIfAborted();
          return answer;
        },
        AbortSignal.any([ctx.stopping, ctx.signal]),
        signIn,
      );
      const answer = readAnswer(
        { account },
        [masker(h.port('redactor'))(JSON.stringify(result).slice(0, 32000)).text],
        readLabels(ctx.space, [account]),
      );
      if (name === 'chrome_tab' && isObject(result) && typeof result['stopped'] === 'string')
        return { ...answer, isError: true, applied: false };
      return writes
        ? { ...answer, receipt: { level: 'submitted', ref: { account }, at: ctx.clock.now() } }
        : answer;
    },
  };
  h.extend('toolRegistry', (r) => r.register(tool));
}
