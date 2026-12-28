import type { Json } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { RulesFile } from './file-state.ts';
import { readGrant } from './grants.ts';
import { NOTES_KEYS, notesIn } from './notes-items.ts';
import { type FolderItem, type SettingItem, endedGrantText, itemTexts, textOf } from './staging.ts';

/** One edit in a file on the disk. A grant can only be taken out there: one that comes is a term of a mandate. */
export interface FileLine {
  /** Which entry of the file, and what it says there. The owner takes or declines exactly that. */
  key: string;
  digest: string;
  item?: SettingItem;
  ends?: string;
}
/** Everything that waits of one file is one change, however often the file or the rules move on (rule 21). */
export interface FileChange {
  of: 'file';
  file: RulesFile;
  lines: FileLine[];
  policyVersion: number;
}

/** What bots had before their signatures ended, asked for as one change: at which epoch of the data it was. */
export interface Again {
  epoch: number;
  /** Not that, but what a newer version can do beyond what the owner signed for: the digest of its list. */
  manifest?: string;
}
/** The run that asked in a talk with the owner. What it says of itself is only shown. */
export interface Asked {
  threadId: string;
  runId: string;
  bot: string;
  by: string;
  reason: string;
  /** Only a new choice checked against the Mac's full list may grant Notes access. */
  notesChecked?: true;
}

export const grantsNotes = (i: SettingItem): boolean =>
  i.kind === 'thing_setting' && i.value !== null && notesIn(i.key) !== null;

export const uncheckedNotes = (w: Waiting): boolean =>
  w.of === 'items' && w.notesChecked !== true && w.items.some(grantsNotes);

const AGAIN =
  'These bots had this before. Its signatures have ended, so it does not count: sign once to give it back.';
const TAKEN_BACK =
  'A device that was not yours had changed this. It is shut until you sign what was there before, or set it anew.';
export const itemsText = (r: Reader, w: Extract<Waiting, { of: 'items' }>): string =>
  textOf([
    ...(w.again === undefined || w.again.manifest !== undefined ? [] : [[AGAIN]]),
    ...(w.takenBack === true ? [[TAKEN_BACK]] : []),
    ...itemTexts(r, w.items),
  ]);

/** A change that waits, as its `proposals` row of kind `rule` keeps it in `source`. */
export type Waiting =
  | ({
      of: 'items';
      items: SettingItem[];
      policyVersion: number;
      again?: Again;
      takenBack?: true;
      /** A part of Xinu Bot asks for it by itself, for this thing of its own (`PolicyChanges.offer`). */
      about?: string;
      /** The account whose words are among the items, so that they go when it is forgotten. */
      account?: string;
    } & Partial<Asked> &
      FromDevice)
  | ({ of: 'folder'; item: FolderItem } & FromDevice)
  | FileChange;
interface FromDevice {
  /** The device on which it was begun. */
  device?: string;
}

/** By which a signed folder or grant finds its change. */
export function targetOf(w: Waiting): string {
  if (w.of === 'file') return `file:rules/${w.file}`;
  return w.of === 'folder' ? `folder:${w.item.folderId}` : 'policy';
}
export function itemsOf(w: Waiting): SettingItem[] {
  if (w.of === 'items') return w.items;
  return w.of === 'file' ? w.lines.flatMap((l) => l.item ?? []) : [];
}
/** The words of each line of an edited file, in order. */
function lineTexts(r: Reader, w: FileChange): string[][] {
  const ofItems = itemTexts(r, itemsOf(w));
  return w.lines.map(({ item, ends }) =>
    item !== undefined ? (ofItems.shift() ?? []) : [...(ends === undefined ? [] : [endedText(r, ends)])],
  );
}
export function fileText(r: Reader, w: FileChange): string {
  // Both staging and signing (including an older proposal) come here. A file has no live Mac selection.
  for (const { item } of w.lines)
    if (item?.kind === 'thing_setting' && item.key.startsWith(NOTES_KEYS) && item.value !== null)
      throw new XinuError('invalid_argument', 'Choose Notes access in Connections on a device');
  return textOf([[`Changed in the file rules/${w.file}`], ...lineTexts(r, w)]);
}

function endedText(r: Reader, id: string): string {
  const row = r.prepare("SELECT * FROM grants WHERE id = ? AND state <> 'revoked'").get([id]);
  if (row === undefined) throw new XinuError('conflict', 'this grant has ended since');
  try {
    return endedGrantText(readGrant(row).body);
  } catch {
    return `No longer without asking: the grant ${id}, which is not as it was signed`;
  }
}

export function shownLines(r: Reader, w: FileChange): Json[] {
  let texts: string[][] = [];
  try {
    texts = lineTexts(r, w);
  } catch {
    // A grant that ended a moment ago: the change is about to be drawn again.
  }
  return w.lines.map(({ key, item, ends }, i) => ({
    ...{ key, text: (texts[i] ?? []).join('\n') },
    ...(item === undefined ? {} : { item }),
    ...(ends === undefined ? {} : { ends }),
  }));
}
