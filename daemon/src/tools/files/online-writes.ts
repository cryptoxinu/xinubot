import type { JsonObject } from '@xinu/proto';
import type { OnlineEditAsk, OnlineEditor, OnlinePlanned } from '../../documents/online/editor.ts';
import type { ActionFacts, ToolContext, ToolResult } from '../types.ts';
import { addressesIn, inLines, listed, onCard } from './card-words.ts';
import { bytes, facts, provably } from './parts.ts';

/** What the owner is asked about a change of a sheet online, and what a policy judges it by. */
export async function onlineFacts(
  editor: OnlineEditor,
  ask: OnlineEditAsk,
  ctx: ToolContext,
): Promise<ActionFacts> {
  const planned = await editor.plan(ask, ctx);
  const { file, plan, who, guard, isPlain } = planned;
  const target: JsonObject = {
    ...{ online: true, ...file.place, space: ctx.space, name: file.name, change: guard, access: who },
    ...{ keepsEarlier: plan.canUndo, plain: isPlain },
  };
  return {
    ...{ risks: [], machine: 'host', target, subject: null, account: file.place.account },
    payload: bytes(wordsOf(planned)),
    // A formula that hands its values on reaches more than whoever can open the sheet.
    ...(plan.sends.length > 0 ? {} : { reach: 'own' as const }),
    ...(plan.canUndo ? { keepsEarlier: true } : {}),
    ...(isPlain ? { plain: true } : {}),
  };
}

const WHO: Record<OnlinePlanned['who'], string> = {
  only_owner: 'Nobody but you can open it.',
  shared: 'Other people can open it and will see the change.',
  unknown: 'Nobody can say here who else can open it.',
};
function wordsOf({ file, plan, who, undoes }: OnlinePlanned): string {
  const texts = plan.steps.flatMap((s) => (s.step === 'put' ? [s.holds.slice(2)] : []));
  return onCard([
    `${undoes === undefined ? 'Change this sheet' : 'Take back an edit of this sheet'}: ${file.name} (${file.account.label})`,
    ...[WHO[who], ''],
    ...inLines(plan.diff, plan.counts.cells),
    ...addressesIn(texts),
    ...listed(plan.sends, 'These formulas of the sheet hand values to the outside:'),
    ...listed(plan.stale, 'Typed numbers that may not fit any more:'),
    ...listed(plan.notes, 'Note:'),
    '',
    'Right before the change the sheet is read again, and where somebody has changed one of these places nothing is done. What somebody types there in the second in which it goes out is replaced.',
    plan.canUndo
      ? 'Undo puts back what stood there. The history of versions at the service has it, too.'
      : 'Undo cannot take this back. The history of versions at the service has the sheet as it was.',
  ]);
}

export const onlineOnce = (editor: OnlineEditor, ask: OnlineEditAsk, ctx: ToolContext): Promise<ToolResult> =>
  provably(ctx, async () => {
    const { answer, path, tag, labels, isSeen } = await editor.run(ask, ctx);
    return {
      ...{ origin: 'untrusted', labels, content: facts(answer) },
      receipt: {
        ...{ level: isSeen ? 'read_back' : 'submitted', at: ctx.clock.now() },
        ref: { path, sha256: tag },
      },
    };
  });
