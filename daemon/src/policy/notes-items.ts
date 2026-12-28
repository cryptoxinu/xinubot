import type { Json, JsonObject } from '@xinu/proto';

/** What the owner has signed of Apple's Notes on one Mac: an item of the kind `thing_setting`. */
export const NOTES_KEYS = 'notes.';
export const notesKey = (account: string): string => `${NOTES_KEYS}${account}.read`;
/** The account that such a key is about. Null: it is none of these keys. */
export const notesIn = (key: string): string | null =>
  /^notes\.(acc_[0-9A-Z]{26})\.read$/.exec(key)?.[1] ?? null;

/** Raised whenever `notesWords` says something else. What was signed before counts no more then. */
const VERSION = 1;
export const MOST_FOLDERS = 50;
export const MOST_ACCOUNTS = 20;

/** Something on that Mac: by its own id, and by the name that the owner was shown. */
export interface Named {
  id: string;
  name: string;
}
export interface NotesScope {
  mac: Named;
  /** The accounts within Notes, such as iCloud. */
  accounts: Named[];
  /** Without it: every folder of these accounts but "Recently Deleted". */
  folders?: Named[];
}

export const scopeValue = ({ mac, accounts, folders }: NotesScope): Json => ({
  v: VERSION,
  mac: { ...mac },
  accounts: accounts.map((a) => ({ ...a })),
  ...(folders === undefined ? {} : { folders: folders.map((f) => ({ ...f })) }),
});

const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown, most: number): v is string =>
  typeof v === 'string' && v !== '' && v.length <= most;
function namedIn(v: unknown): Named | null {
  if (!isObject(v) || Object.keys(v).sort().join() !== 'id,name') return null;
  const { id, name } = v;
  return isText(id, 512) && isText(name, 200) ? { id, name } : null;
}
function listIn(v: unknown, most: number): Named[] | null {
  if (!Array.isArray(v) || v.length === 0 || v.length > most) return null;
  const all = v.flatMap((x) => namedIn(x) ?? []);
  return all.length === v.length && new Set(all.map((x) => x.id)).size === v.length ? all : null;
}
/** Null for whatever is not the value of this version, letter by letter. */
export function scopeIn(value: unknown): NotesScope | null {
  if (!isObject(value) || value['v'] !== VERSION) return null;
  if (Object.keys(value).some((k) => !['v', 'mac', 'accounts', 'folders'].includes(k))) return null;
  const [mac, accounts] = [namedIn(value['mac']), listIn(value['accounts'], MOST_ACCOUNTS)];
  if (mac === null || accounts === null) return null;
  if (value['folders'] === undefined) return { mac, accounts };
  const folders = listIn(value['folders'], MOST_FOLDERS);
  return folders === null ? null : { mac, accounts, folders };
}

/** What the owner signs, in sentences. `quote` and `space` as the sheet writes them. */
export function notesWords({ mac, accounts, folders }: NotesScope, quote: (s: string) => string): string[] {
  const all = (names: readonly Named[]): string => names.map((n) => quote(n.name)).join(', ');
  return [
    `Your bots may search and read the notes in Apple's Notes on the Mac ${quote(mac.name)}, in ${accounts.length === 1 ? 'the account' : 'the accounts'} ${all(accounts)}.`,
    folders === undefined
      ? 'Every folder there counts, also one that you make later, and "Recently Deleted" never does.'
      : `Only ${folders.length === 1 ? 'this folder counts' : 'these folders count'}: ${all(folders)}. A folder inside one of them counts when you name it too.`,
    "What a task needs of a note goes to this space's model providers. No note is changed, and of a locked one only the title is read.",
  ];
}
