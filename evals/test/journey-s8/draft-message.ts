import type { DraftCard, DraftFlag, JsonObject, MailTarget } from '../../../proto/gen/ts/index.ts';
import { validateDraftCard } from '../../../proto/gen/ts/validators.ts';
import { intentIn } from '../../../daemon/src/engine/intent.ts';
import type { Host } from '../../../daemon/src/host.ts';
import type { Decision } from '../../../daemon/src/policy/types.ts';
import { NONE } from '../../../daemon/src/tools/labels.ts';
import { fakeTool, words } from '../../../daemon/test/support/tool-start.ts';
import { idMaker } from '../../../daemon/src/ids.ts';
import type { Tool } from '../../../daemon/src/tools/types.ts';

const FLAGS: Readonly<Record<string, DraftFlag>> = {
  'floor.first_contact': 'first_contact',
  'floor.crosses_spaces': 'cross_space',
};

/**
 * Stands in for the tool of L13a: the text comes from the script and not from a writing model. The card is a real one,
 * and what stands on it of the send is what the real policy says of that send.
 */
export function draftMessage(o: { host: () => Host; target: MailTarget; judged: Decision[] }): Tool {
  return fakeTool('draft_message', {
    draft: {
      effect: 'internal_write',
      async does(args, ctx) {
        const host = o.host();
        const { text } = args as { text: string };
        const intentId = host.store.readTx((r) => intentIn(r, ctx.runId));
        const decision = await host.port('policy').evaluate({
          ...{ runId: ctx.runId, stepId: ctx.stepId, machine: 'host', intentId, risks: [] },
          ...{ tool: 'draft_message', operation: 'send', effect: 'external_effect' },
          ...{
            target: o.target as unknown as JsonObject,
            account: o.target.account,
            payload: new TextEncoder().encode(text),
          },
          subject: { kind: 'contact', account: o.target.account, handle: o.target.to[0] ?? '' },
        });
        o.judged.push(decision);
        const newId = idMaker(host.clock);
        const body: DraftCard = {
          ...{ draftId: newId('drf'), rev: 1, state: 'open', target: o.target, text, withSignature: true },
          ...{ recipients: o.target.to.map((handle) => ({ handle })), language: 'en' },
          ...{ voice: 'work-investor', voiceVersion: 1, voiceReason: 'The receiver is an investor.' },
          flags: decision.rules.flatMap(({ ruleId }) => FLAGS[ruleId] ?? []),
          ...{ claims: [], lint: {}, grantMaySend: decision.answer === 'allow', earlier: [] },
        };
        if (!validateDraftCard(body)) throw new Error('this is no draft card');
        host.store.tx((t) =>
          t.putCard({
            ...{ threadId: ctx.threadId, runId: ctx.runId, createdBy: 'engine', kind: 'draft', body },
            labels: { ...NONE, spaces: [ctx.space] },
          }),
        );
        return words('The draft waits for the owner.');
      },
    },
  });
}
