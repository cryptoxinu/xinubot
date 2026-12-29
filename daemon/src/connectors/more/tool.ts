import type { Json, JsonObject } from '@xinu/proto';
import { rowOf } from '../../connections/rows.ts';
import { registerConnection } from '../../connections/registry.ts';
import type { ConnectionDescriptor, Credentials } from '../../connections/types.ts';
import { EffectNotApplied } from '../../engine/types.ts';
import { ownerZone } from '../../engine/zone.ts';
import type { Host } from '../../host.ts';
import { sameJson } from '../../policy/case.ts';
import { registerFacts, registerStoreAccess } from '../../policy/index.ts';
import { readAnswer, readLabels } from '../../tools/account-answers.ts';
import { requireGoing } from '../../tools/limits.ts';
import { argsText } from '../../tools/schema.ts';
import type { ActionFacts, Operation, Tool, ToolContext } from '../../tools/types.ts';
import { registerAccountTool } from '../../web/accounts.ts';
import { registerLinks } from '../../web/address-record.ts';
import { isObject } from '../shared/api-reader.ts';
import { masker } from '../shared/mask.ts';
import { connected } from './account.ts';
import { datesOf } from './day.ts';
import { reportRefusal } from './failure.ts';
import { appLinks, resultText } from './results.ts';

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
    maxChars: 34000,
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
  details?(
    op: string,
    args: Record<string, string>,
    run: string,
    ctx: ToolContext,
  ): Pick<ActionFacts, 'target' | 'payload' | 'risks' | 'typed'> | undefined;
  call(
    op: string,
    args: Record<string, string>,
    c: Credentials,
    run: string,
    ctx?: ToolContext,
  ): Promise<Json>;
}
export function bring(h: Host, app: App): void {
  const { descriptor, operations, description } = app;
  const name = descriptor.id;
  registerConnection(descriptor);
  registerFacts(name, '*', []);
  if (name === 'chrome_tab') registerFacts(name, 'type', ['typed']);
  registerAccountTool(name, name);
  registerLinks(name, appLinks, { opens: false });
  const local = name === 'things' || name === 'bear';
  if (local)
    registerStoreAccess(name, (target) => {
      const account = typeof target['account'] === 'string' ? target['account'] : '';
      const { label, signIn } = h.store.readTx((r) => connected(r, name, account, rowOf(r, account).space));
      return Promise.resolve({ ref: label, version: signIn, access: 'only_owner' });
    });
  function facts(op: string, a: Record<string, string>, ctx: ToolContext) {
    const account = String(a['account']);
    const { signIn, label } = h.store.readTx((r) => connected(r, name, account, ctx.space));
    const extra =
      operations[op]?.effect === 'external_effect' ? app.details?.(op, a, ctx.runId, ctx) : undefined;
    return {
      account,
      subject: { kind: 'account', account } as const,
      machine: 'host' as const,
      risks: [],
      ...(local
        ? {
            reach: 'own' as const,
            keepsEarlier: op === 'add' || (name === 'bear' && op === 'change' && a['mode'] !== 'replace'),
          }
        : {}),
      payload: Buffer.from(argsText(a)),
      ...extra,
      target: { ...a, account, signIn, label, ...extra?.target },
    };
  }
  const resolved = (raw: unknown) =>
    datesOf(name, raw as Record<string, string>, h.clock.now(), h.store.readTx(ownerZone));
  const tool: Tool = {
    name,
    description,
    operations,
    load: 'deferred',
    localSummary: description.slice(0, 100),
    summary: () => 'Working in ' + descriptor.name,
    facts: (op, raw, ctx) => Promise.resolve(facts(op, resolved(raw), ctx)),
    async run(op, raw, ctx) {
      requireGoing(ctx);
      const a = resolved(raw);
      const { account, target, payload } = facts(op, a, ctx);
      const writes = operations[op]?.effect === 'external_effect';
      if (
        writes &&
        (!ctx.approved ||
          !sameJson(ctx.approved.target, target) ||
          !Buffer.from(payload).equals(ctx.approved.payload))
      )
        throw new EffectNotApplied('Choose the current account and item.');
      const result = await h
        .port('connections')
        .use(
          account,
          ctx.space,
          async (c, signal) => {
            requireGoing(ctx);
            const answer = await app.call(op, a, c, ctx.runId, ctx);
            signal.throwIfAborted();
            return answer;
          },
          AbortSignal.any([ctx.stopping, ctx.signal]),
          target.signIn,
        )
        .catch((error: unknown) =>
          reportRefusal(h.store, h.port('connections'), account, target.signIn, error),
        );
      const answer = readAnswer(
        { account },
        [resultText(result, masker(h.port('redactor')))],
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
