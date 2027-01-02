import type { JsonObject } from '@xinu/proto';
import { reachesOut } from '../../documents/editor.ts';
import { isInExcel } from '../../connections/files/excel.ts';
import { writtenBy } from '../../connections/files/steps.ts';
import type { PlannedCopy } from '../../documents/online/beside.ts';
import {
  type OnlineEditAsk,
  type OnlineEditor,
  type PlannedInPlace,
  accessOf,
  keepsEarlier,
} from '../../documents/online/editor.ts';
import { textsOf } from '../../documents/online/asks.ts';
import { takesAway } from '../../documents/takes-away.ts';
import type { ActionFacts, ToolContext, ToolResult } from '../types.ts';
import { addressesIn, inLines, listed, onCard } from './card-words.ts';
import { bytes, facts, provably } from './parts.ts';

/** What the owner is asked about a change of a file online, and what a policy judges it by. */
export async function onlineFacts(
  editor: OnlineEditor,
  ask: OnlineEditAsk,
  ctx: ToolContext,
): Promise<ActionFacts> {
  const planned = await editor.plan(ask, ctx);
  const { file, guard } = planned;
  const isUnasked = editor.isSignedUnasked(ask, ctx);
  const isPlain = planned.isPlain && !isUnasked;
  const isCopy = 'copy' in planned;
  const isKept = keepsEarlier(planned) && !isUnasked;
  const target: JsonObject = {
    ...{ online: true, ...file.online, space: ctx.space, name: file.name, change: guard },
    ...accessOf(planned),
    ...{ keepsEarlier: isKept, plain: isPlain, ...(isCopy ? { newName: planned.copy.name } : {}) },
  };
  const sends = isCopy ? reachesOut(planned.copy.told) : planned.plan.sends.length > 0;
  return {
    ...{ risks: [], machine: 'host', target, subject: null, account: file.online.account },
    payload: bytes(isCopy ? wordsOfCopy(planned, ask) : wordsOf(planned)),
    // A formula that hands its values on reaches more than whoever can open the sheet.
    ...(sends ? {} : { reach: 'own' as const }),
    ...(isKept ? { keepsEarlier: true } : {}),
    ...(isPlain ? { plain: true } : {}),
    // A copy leaves every row of the old file where it is.
    deletes: !isCopy && takesAway(ask, planned.plan.diff),
    ...(!isCopy && planned.isArranged ? { asksEachTime: true as const } : {}),
  };
}

const WHO: Record<PlannedInPlace['who'], string> = {
  only_owner: 'Nobody but you can open it.',
  shared: 'Other people can open it and will see the change.',
  unknown: 'Nobody can say here who else can open it.',
};
function wordsOf({ file, plan, who, undoes }: PlannedInPlace): string {
  const isInFile = isInExcel(file.file);
  const what = isInFile ? 'workbook' : 'sheet';
  const beside = `somebody puts a row in or takes one out in the seconds in which it goes out, and the change comes into the row beside. The answer then names that row and what it held`;
  return onCard({
    head: [
      `${undoes === undefined ? `Change this ${what}` : `Take back an edit of this ${what}`}: ${file.name} (${file.account.label})`,
      ...[WHO[who], ''],
    ],
    what: inLines(plan.diff, plan.counts.cells),
    warnings: [
      listed(plan.sends, 'These formulas of the sheet hand values to the outside:'),
      addressesIn(writtenBy(plan.steps).map((h) => h.slice(2))),
      listed(plan.stale, 'Typed numbers that may not fit any more:'),
      listed(plan.notes, 'Note:'),
    ],
    end: [
      '',
      `Right before the change the ${what} is read again, and where somebody has changed one of these places nothing is done. What somebody types there in the seconds until it goes out is replaced.`,
      plan.canUndo
        ? `Undo puts back what stood there, but for one case: ${beside}. Then only the history of versions at the service has it.`
        : `Undo cannot take this back. The history of versions at the service has the ${what} as it was. Watch for one case: ${beside}.`,
    ],
  });
}

const WHO_OF_COPY: Record<PlannedCopy['who'], string> = {
  only_owner: 'Nobody but you can open the old one or its folder, and so the new one.',
  shared:
    'Other people can open the old one or its folder. Whoever can open the folder can open the new one, too.',
  unknown: 'Nobody can say here who else can open its folder, and with it the new one.',
};
function wordsOfCopy({ file, copy, who, why }: PlannedCopy, ask: OnlineEditAsk): string {
  const { lines, told } = copy;
  const { counts } = told as { counts?: Record<string, number> };
  const count = counts === undefined ? lines.length : Object.values(counts).reduce((a, b) => a + b, 0);
  const list = (key: string, says: string): string[] => listed(told[key], says);
  return onCard({
    head: [
      `Put a changed copy beside this file: ${file.name} (${file.account.label})`,
      `The new file is called ${copy.name}. The old one stays as it is, and no other file is replaced.`,
      `Why it is a copy: ${why}.`,
      ...[WHO_OF_COPY[who], ''],
    ],
    what: inLines(lines, count),
    warnings: [
      list('sends', 'When the file is opened, these formulas hand the new values to the outside:'),
      list('leadsOut', 'When the file is opened, this in it leads outside by itself:'),
      addressesIn(textsOf(ask)),
      list('notUpdated', 'These show old numbers until the app refreshes them:'),
      list('stale', 'Typed numbers that may not fit any more:'),
      list('notes', 'Note:'),
    ],
  });
}

export const onlineOnce = (editor: OnlineEditor, ask: OnlineEditAsk, ctx: ToolContext): Promise<ToolResult> =>
  provably(ctx, async () => {
    const { answer, path, tag, labels, isSeen, isUnseen, isPart, compared } = await editor.run(ask, ctx);
    return {
      ...{ origin: 'untrusted', labels, content: facts(answer) },
      receipt: {
        ...{ level: isSeen ? 'read_back' : 'submitted', at: ctx.clock.now() },
        ref: {
          ...{ path, sha256: tag },
          ...(isPart === true ? { part: true } : {}),
          // The service has taken it, and only a look can say what came of it.
          ...(isUnseen ? { unseen: true } : {}),
          ...(compared === undefined ? {} : { compared }),
        },
      },
    };
  });
