import type { Reader } from '../engine/rows.ts';
import { insideQuotes } from './outside-name.ts';

export const MAC_FOLDERS = 'mac-folders:';
export const macKey = (id: string): string => MAC_FOLDERS + id;
export const macId = (key: string): string | undefined => /^mac-folders:(dev_[0-9A-Z]{26})$/.exec(key)?.[1];
export const eligibleMac = "kind = 'mac' AND host_installed = 0 AND state = 'enrolled' AND is_owners = 1";

interface Selection {
  selection: string;
  folders: { name: string; space: string }[];
}
const record = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x);

/** A new opaque selection for every visit to the panel. No path or bookmark goes into policy. */
export function choice(value: unknown): Selection | null {
  if (!record(value) || Object.keys(value).length !== 2) return null;
  const { selection, folders } = value;
  if (
    typeof selection !== 'string' ||
    !/^[-a-f0-9]{36}$/i.test(selection) ||
    !Array.isArray(folders) ||
    folders.length === 0 ||
    folders.length > 50
  )
    return null;
  const checked: Selection['folders'] = [];
  for (const f of folders) {
    if (!record(f) || Object.keys(f).length !== 2) return null;
    const { name, space } = f;
    if (
      typeof name !== 'string' ||
      !name ||
      name.length > 255 ||
      /\p{C}/u.test(name) ||
      (space !== 'personal' && space !== 'work')
    )
      return null;
    checked.push({ name, space });
  }
  return { selection, folders: checked };
}

export function folderWords(r: Reader, key: string, value: unknown): string[] | null {
  const id = macId(key);
  if (!id) return null;
  const mac = r.prepare(`SELECT name FROM devices WHERE id = ? AND ${eligibleMac}`).get([id]);
  if (value === null) return ['End searches on this Mac and forget its waiting searches.'];
  const c = choice(value);
  if (mac === undefined || c === null) return null;
  return [
    `Let your bots find files on “${insideQuotes(String(mac['name']))}”. Only files you pick are copied.`,
    ...c.folders.map((f) => `${f.space === 'work' ? 'Work' : 'Personal'} · “${insideQuotes(f.name)}”`),
  ];
}
