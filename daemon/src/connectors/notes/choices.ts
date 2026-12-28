import type { ConnectionChoice, NotesAnswer } from '@xinu/proto';
import { plain } from '../../connections/identity.ts';
import { MOST_ACCOUNTS, type Named, type NotesScope } from '../../policy/notes-items.ts';
import { visible } from '../../policy/odd-characters.ts';
import type { MaskSecrets } from '../shared/mask.ts';

const MOST_NAME = 120;
// The setting counts UTF-16 units. Never cut off the account that tells two folders apart.
const MOST_SIGNED = 200;

function repeated(names: string[]): Set<string> {
  const seen = new Set<string>();
  const twice = new Set<string>();
  for (const name of names) {
    if (seen.has(name)) twice.add(name);
    seen.add(name);
  }
  return twice;
}

/** Compare what the sheet actually prints, including names that masking or shortening made equal. */
export function notesChoices(
  mask: MaskSecrets,
  mac: Named,
  said: NotesAnswer,
  taken: ReadonlySet<string>,
  prior: NotesScope | null,
): ConnectionChoice[] {
  const title = ({ name }: Named): string => {
    const line = visible(plain(mask(name).text, MOST_NAME)).replaceAll('"', "'");
    return plain(line, line.length > MOST_SIGNED ? MOST_SIGNED / 2 : MOST_NAME) || 'Notes';
  };
  // Older Macs silently stopped after 20 accounts. Only an explicit end proves that page is complete.
  const unverified = said.accounts?.length === MOST_ACCOUNTS && said.more !== false;
  const partial = unverified || said.more === true || said.cut === true || said.folders === undefined;
  const rows: ConnectionChoice[] = [{ id: mac.id, title: title(mac), kind: partial ? 'mac_partial' : 'mac' }];
  const accounts = (said.accounts ?? []).map((a) => ({ id: a.id, title: title(a) }));
  // Even an account already used in another space can have the same name on the Mac.
  const alike = repeated(accounts.map((a) => a.title));
  const folders = (said.folders ?? []).map((f) => ({ id: f.id, account: f.account, title: title(f) }));
  const shared = repeated(folders.map((f) => f.title));
  for (const account of accounts) {
    if (taken.has(account.id)) continue;
    const ambiguous = alike.has(account.title);
    const selected = !ambiguous && prior?.accounts.some((x) => x.id === account.id) === true;
    rows.push({
      ...account,
      kind: ambiguous ? 'ambiguous_account' : 'account',
      access: selected ? 'read' : 'none',
    });
    // A folder beyond the end of the list could have the same name. Keep the account for retry.
    if (ambiguous || partial) continue;
    const here = folders.filter((f) => f.account === account.id);
    const twins = repeated(here.map((f) => f.title));
    for (const f of here) {
      const label = shared.has(f.title) && !twins.has(f.title) ? `${f.title} (${account.title})` : f.title;
      const blocked = twins.has(f.title) || label.length > MOST_SIGNED;
      const kept = selected && !blocked && prior?.folders?.some((x) => x.id === f.id) === true;
      rows.push({
        id: f.id,
        title: label,
        kind: blocked ? `ambiguous_folder:${account.id}` : `folder:${account.id}`,
        access: kept ? 'read' : 'none',
      });
    }
  }
  // A literal folder name may itself look just like another folder with its account added.
  const collisions = repeated(rows.filter((r) => r.kind.includes('folder:')).map((r) => r.title));
  return rows.map((r) =>
    r.kind.startsWith('folder:') && collisions.has(r.title)
      ? { ...r, kind: `ambiguous_${r.kind}`, access: 'none' }
      : r,
  );
}

/** Check the exact ids and labels, and that each chosen folder belongs to a chosen account. */
export function matchesChoices(rows: ConnectionChoice[], scope: NotesScope): boolean {
  const matches = (row: ConnectionChoice, x: Named) => row.id === x.id && row.title === x.name;
  const [mac] = rows;
  if (mac?.kind !== 'mac' || !matches(mac, scope.mac)) return false;
  if (!scope.accounts.every((x) => rows.some((r) => r.kind === 'account' && matches(r, x)))) return false;
  if (scope.folders === undefined) return true;
  const kinds = new Set(scope.accounts.map((x) => `folder:${x.id}`));
  const missing = new Set(kinds);
  for (const folder of scope.folders) {
    const found = rows.filter((r) => r.kind.startsWith('folder:') && r.id === folder.id);
    const [row] = found;
    if (found.length !== 1 || !row || !kinds.has(row.kind) || !matches(row, folder)) return false;
    missing.delete(row.kind);
  }
  return missing.size === 0;
}
