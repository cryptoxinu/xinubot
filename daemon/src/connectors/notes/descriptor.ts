import type { NotesAnswer } from '@xinu/proto';
import { plain } from '../../connections/identity.ts';
import { ConnectionError } from '../../connections/oauth.ts';
import { changeRow, findRow, stateOf } from '../../connections/rows.ts';
import type {
  Account,
  ConnectionDescriptor,
  ConnectionReason,
  Credentials,
  Proved,
} from '../../connections/types.ts';
import type { Reader } from '../../engine/rows.ts';
import type { NotesMac, NotesSaid, OwnerNotes } from '../../gateway/notes.ts';
import { sameJson } from '../../policy/case.ts';
import type { PolicyChanges } from '../../policy/changes.ts';
import { type Named, type NotesScope, notesKey, scopeValue } from '../../policy/notes-items.ts';
import { dropSettings } from '../../policy/setting-rows.ts';
import type { Clock } from '../../ports.ts';
import type { Store, Tx } from '../../store/index.ts';
import type { MaskSecrets } from '../shared/mask.ts';
import { MAC_STEP, NOTES_GUIDE } from './guide.ts';
import { APPLE_NOTES, signedScope } from './signing.ts';
import {
  NO_ACCOUNT,
  NO_MAC,
  PROOF,
  REMOVE_BY,
  SHEET,
  SIGN_FIRST,
  didNotOpen,
  macOSAsks,
  macOSRefused,
  noAnswer,
  notOpen,
  taken,
} from './words.ts';

export interface DescriptorParts {
  clock: Clock;
  store: () => Store;
  notes: () => OwnerNotes;
  mask: MaskSecrets;
  changes: () => Pick<PolicyChanges, 'offer' | 'offered'>;
  /** What a look met of a connection that worked before. */
  failed: (account: string, reason: ConnectionReason) => void;
}
const aboutOf = (account: string): string => `notes:${account}`;
const NO_SIGNAL = new AbortController().signal;
const MOST_NAME = 120;

export function notesDescriptor(p: DescriptorParts): ConnectionDescriptor {
  const { clock, store } = p;
  const macsNow = (): NotesMac[] => store().readTx((r) => p.notes().macs(r));
  const signedOf = (a: Account): NotesScope | null => store().readTx((r) => signedScope(r, a.id));
  const look = (mac: string, c: Credentials, accounts?: readonly Named[]): Promise<NotesSaid> =>
    p.notes().ask({
      ...{ mac, signal: c.signal ?? NO_SIGNAL },
      question: { what: 'look', ...(accounts === undefined ? {} : { accounts: accounts.map((x) => x.id) }) },
    });
  /** As the owner reads it on the sheet that they sign: one line, and no secret that somebody made a name of. */
  const named = ({ id, name }: Named): Named => ({
    id,
    name: plain(p.mask(name).text, MOST_NAME) || 'Notes',
  });

  /** The Mac is found and not asked for: the one that was signed for while it is there, else the one that is in use. */
  function macFor(before: NotesScope | null): NotesMac | undefined {
    const macs = macsNow();
    const signed = macs.find((m) => m.id === before?.mac.id);
    return signed?.isOpen === true || macs[0]?.isOpen !== true ? (signed ?? macs[0]) : macs[0];
  }

  /** What stands in the way on that Mac, in one sentence, or what there is. */
  async function met(mac: NotesMac, c: Credentials): Promise<string | NotesAnswer> {
    if (!mac.isOpen) return notOpen(mac.name);
    const said = await look(mac.id, c);
    if (said === 'late' || said === 'stopped' || said === 'private') return noAnswer(mac.name);
    if (said === 'away' || said === 'left') return notOpen(mac.name);
    const { reason } = said;
    if (reason === undefined) return said;
    switch (reason) {
      case 'waiting':
        return macOSAsks(mac.name);
      case 'refused':
        return macOSRefused(mac.name);
      case 'closed':
        return didNotOpen(mac.name);
      case 'gone':
      case 'failed':
        return noAnswer(mac.name);
    }
  }

  /** Finds the Mac and what is in Notes there, and lays it before the owner to be signed. Null: that is done. */
  async function found(a: Account, c: Credentials): Promise<string | null> {
    const before = signedOf(a);
    const mac = macFor(before);
    if (mac === undefined) return NO_MAC;
    const said = await met(mac, c);
    if (typeof said === 'string') return said;
    const there = said.accounts ?? [];
    if (there.length === 0) return NO_ACCOUNT;
    const others = store().readTx((r) => accountsOfOthers(r, a.id, mac.id));
    const accounts = there.filter((x) => !others.has(x.id));
    if (accounts.length === 0) return taken(mac.name);
    // Folders that were chosen stay chosen, as long as they are there.
    const chosen = before?.mac.id === mac.id ? before.folders : undefined;
    const folders = chosen?.filter((f) => said.folders?.some((x) => x.id === f.id));
    const scope: NotesScope = {
      ...{ mac: named(mac), accounts: accounts.map(named) },
      ...(folders === undefined || folders.length === 0 ? {} : { folders }),
    };
    offer(a, scope);
    return null;
  }
  function offer(a: Account, scope: NotesScope): void {
    const value = scopeValue(scope);
    store().tx((t) => {
      const signed = signedScope(t, a.id);
      const isSigned = signed !== null && sameJson(scopeValue(signed), value);
      const items = isSigned ? [] : [{ kind: 'thing_setting' as const, key: notesKey(a.id), value }];
      p.changes().offer(t, aboutOf(a.id), items, a.id);
    });
  }

  /** The guide goes on at its first step: another Mac or other accounts have to be signed. */
  const again = (a: Account): ConnectionReason => {
    store().tx((t) => {
      if (findRow(t, a.id) !== null)
        changeRow(t, clock, a.id, { connection: { guide: NOTES_GUIDE, setupStep: MAC_STEP } });
    });
    return 'setup_incomplete';
  };
  /** Whether what was signed can be read there now. */
  async function lookNow(a: Account, c: Credentials): Promise<ConnectionReason | null> {
    const scope = signedOf(a);
    if (scope === null || !macsNow().some((m) => m.id === scope.mac.id)) return again(a);
    const said = await look(scope.mac.id, c, scope.accounts);
    if (typeof said === 'string') return 'server_unreachable';
    if (said.reason === 'refused' || said.reason === 'waiting') return 'host_permission';
    if (said.reason !== undefined) return 'server_unreachable';
    return scope.accounts.some((x) => said.accounts?.some((y) => y.id === x.id) === true) ? null : again(a);
  }

  return {
    ...{ id: APPLE_NOTES, name: 'Notes', aliases: ['Apple Notes'], group: 'apple', accountKind: APPLE_NOTES },
    ...{ route: 'built_in', signIn: 'mac_permission', registration: NOTES_GUIDE, note: SHEET },
    ...{ removeBy: REMOVE_BY, isOftenOff: true, isUntried: true },
    can: { reads: ["your notes in Apple's Notes"], asks: [] },

    async ownStep(a, c, step): Promise<{ missing?: string }> {
      if (step === MAC_STEP) {
        const missing = await found(a, c);
        return missing === null ? {} : { missing };
      }
      const isSigned = store().readTx(
        (r) => signedScope(r, a.id) !== null && p.changes().offered(r, aboutOf(a.id)) === null,
      );
      return isSigned ? {} : { missing: SIGN_FIRST };
    },
    // Notes tells nobody whose account it is, so two Macs of one person are two connections.
    identity: () => Promise.resolve(null),

    async proof(a, c): Promise<Proved> {
      const reason = await lookNow(a, c);
      if (reason !== null) {
        if (stateOf(a).inForce > 0) p.failed(a.id, reason);
        throw new ConnectionError(reason);
      }
      return { account: `On ${signedOf(a)?.mac.name ?? 'your Mac'}`, item: PROOF };
    },
    /** One that works is not asked, as Notes would open on the Mac each time. The next read finds out. */
    health(a, c): Promise<ConnectionReason | null> {
      const scope = signedOf(a);
      if (scope === null || !macsNow().some((m) => m.id === scope.mac.id)) return Promise.resolve(again(a));
      return a.state === 'ok' ? Promise.resolve(null) : lookNow(a, c);
    },
    line: (a) => (typeof a.config['mac'] === 'string' ? `On ${a.config['mac']}` : 'On your Mac'),
    waits: (r, a) => p.changes().offered(r, aboutOf(a.id)),
    forget(a): Promise<void> {
      store().tx((t) => forgetNotes(t, p, a.id));
      return Promise.resolve();
    },
  };
}

/** What the owner signed and what waits for a signature. There is nothing else of Notes in here. */
export function forgetNotes(t: Tx, p: Pick<DescriptorParts, 'changes'>, account: string): void {
  dropSettings(t, [notesKey(account)]);
  p.changes().offer(t, aboutOf(account), []);
}

/** The accounts of that Mac which other connections read, so that no note is in two spaces. */
function accountsOfOthers(r: Reader, account: string, mac: string): ReadonlySet<string> {
  const rows = r
    .prepare("SELECT id FROM accounts WHERE kind = ? AND id <> ? AND state <> 'removing'")
    .all([APPLE_NOTES, account]);
  const scopes = rows.flatMap((x) => signedScope(r, String(x['id'])) ?? []);
  return new Set(scopes.filter((s) => s.mac.id === mac).flatMap((s) => s.accounts.map((x) => x.id)));
}
