import type { NamedFile } from '../../connections/files/which.ts';
import { isInExcel } from '../../connections/files/excel.ts';
import type { Proof } from '../../connections/files/types.ts';
import type { Separator } from '../csv/read.ts';
import { type CellChange, type LocalChange, type TextChange, beginsAsFormula, valuesOf } from '../edits.ts';
import type { ByCode } from '../editor.ts';
import type { OwnersWord } from '../signed.ts';
import type { Change } from '../work.ts';
import type { OnlineFile } from './source.ts';

/** A change of a file at a service, as a tool gives it. */
export type OnlineChange =
  | {
      op: 'online';
      given: NamedFile;
      baseTag: string;
      changes: CellChange[];
      /** The owner wants a changed copy, where the file itself could be changed. */
      isCopy?: boolean;
      separator?: Separator;
      onSigned?: OwnersWord;
      signs?: true;
      byCode?: ByCode;
      /** The edit, or its action, of which this shall do the same once more. */
      again?: string;
    }
  | {
      op: 'online_text';
      given: NamedFile;
      baseTag: string;
      change: TextChange;
      isUntracked: boolean;
      onSigned?: OwnersWord;
      signs?: true;
      again?: string;
    };
/** What a tool asks for of a file at a service. */
export type OnlineEditAsk = OnlineChange | { op: 'undo'; editId: string };

export const AS_ASKED = 'a changed copy was asked for, so the file itself stays as it is';
export const IS_SIGNED =
  'the file is signed, or may be, so the change is in a copy and the file itself stays as it is';
const STAYS = 'so the change is in a copy and the file itself stays as it is';
/** Why a file is changed as a copy, in words for the owner. */
export function whyNot({ file }: OnlineFile, proof: Proof): string {
  if (isInExcel(file))
    return proof === 'fails'
      ? `Excel for the web did not change a small workbook of ours in this account as it was told, ${STAYS}`
      : `nobody has seen yet that Excel for the web changes workbooks of this account as it is told, ${STAYS}. It is tried now with a small workbook of ours, and once that holds the next change goes into the file itself`;
  return `the service lets no program change such a file in its place, ${STAYS}`;
}

/** What goes along with an edit of a file and means nothing for a sheet of Google. */
export function extraIn(ask: OnlineChange): string | null {
  if (ask.op === 'online_text') return 'edits';
  return ask.separator ?? ask.onSigned ?? (ask.isCopy === true ? 'copy' : null);
}

/** The change as it is made on a file here. */
export function changeOf(ask: OnlineChange, changes: LocalChange[], isUntrusted: boolean): Change {
  const onSigned = {
    ...(ask.onSigned === undefined ? {} : { onSigned: ask.onSigned }),
    ...(ask.signs === true ? { signs: ask.signs } : {}),
  };
  if (ask.op === 'online_text')
    return { op: 'text', change: ask.change, isUntracked: ask.isUntracked, ...onSigned };
  const { separator, byCode } = ask;
  const how = {
    // The tool lets only a text begin like a formula (`typedValue`).
    formulasAsText: isUntrusted || (byCode === undefined && changes.flatMap(valuesOf).some(beginsAsFormula)),
    ...(separator === undefined ? {} : { separator }),
  };
  return { op: 'cells', changes, ...how, ...onSigned };
}

/** The texts that an edit brings into a copy. */
export function textsOf(ask: OnlineEditAsk): string[] {
  if (ask.op === 'undo') return [];
  if (ask.op === 'online_text')
    return 'fill' in ask.change ? Object.values(ask.change.fill) : ask.change.edits.map((e) => e.replace);
  return ask.changes
    .flatMap((c) => (c.op === 'structure' ? [] : valuesOf(c)))
    .filter((v) => typeof v === 'string');
}
