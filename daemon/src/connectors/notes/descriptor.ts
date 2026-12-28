import type { ConnectionChoice, NotesAnswer } from '@xinu/proto';
import { ConnectionError } from '../../connections/oauth.ts';
import { changeRow, findRow, stateOf } from '../../connections/rows.ts';
import type {
  Account,
  ConnectionDescriptor,
  ConnectionReason,
  Credentials,
  OwnStep,
  Proved,
} from '../../connections/types.ts';
import { XinuError } from '../../errors.ts';
import type { NotesMac, NotesSaid, OwnerNotes } from '../../gateway/notes.ts';
import { sameJson } from '../../policy/case.ts';
import type { PolicyChanges } from '../../policy/changes.ts';
import { type NotesScope, notesIn, notesKey, scopeIn, scopeValue } from '../../policy/notes-items.ts';
import type { ChangedItem } from '../../policy/registries.ts';
import { dropSettings } from '../../policy/setting-rows.ts';
import type { Clock } from '../../ports.ts';
import type { Store, Tx } from '../../store/index.ts';
import type { MaskSecrets } from '../shared/mask.ts';
import { matchesChoices, notesChoices } from './choices.ts';
import { MAC_STEP, NOTES_GUIDE } from './guide.ts';
import { APPLE_NOTES, accountsOfOthers, signedScope } from './signing.ts';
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
  changes: () => Pick<PolicyChanges, 'offer'>;
  /** What a look met of a connection that worked before. */
  failed: (account: string, reason: ConnectionReason) => void;
}
const aboutOf = (account: string): string => `notes:${account}`;
const NO_SIGNAL = new AbortController().signal;

export function notesDescriptor(
  p: DescriptorParts,
): ConnectionDescriptor & { beforeStage: (item: ChangedItem) => Promise<void> } {
  const { clock, store } = p;
  const macsNow = (): NotesMac[] => store().readTx((r) => p.notes().macs(r));
  const signedOf = (a: Account): NotesScope | null => store().readTx((r) => signedScope(r, a.id));

  /** A reply about a previous selection says nothing about the health of this one. */
  async function signedLook(a: Account, c: Credentials, scope: NotesScope): Promise<NotesSaid> {
    const checkScope = (): void => {
      const now = signedOf(a);
      if (now === null || !sameJson(scopeValue(scope), scopeValue(now)))
        throw new XinuError('superseded', 'which notes may be read changed during this check');
    };
    const said = await p.notes().ask({
      mac: scope.mac.id,
      signal: c.signal ?? NO_SIGNAL,
      checkScope,
      question: {
        what: 'look',
        accounts: scope.accounts.map((x) => x.id),
        ...(scope.folders === undefined ? {} : { folders: scope.folders.map((x) => x.id) }),
      },
    });
    checkScope();
    return said;
  }

  /** The Mac is found and not asked for: the one that was signed for while it is there, else the one that is in use. */
  function macFor(before: NotesScope | null): NotesMac | undefined {
    const macs = macsNow();
    const signed = macs.find((m) => m.id === before?.mac.id);
    return signed?.isOpen === true || macs[0]?.isOpen !== true ? (signed ?? macs[0]) : macs[0];
  }

  /** What stands in the way on that Mac, in one sentence, or what there is. */
  async function met(mac: NotesMac, signal: AbortSignal): Promise<string | NotesAnswer> {
    if (!mac.isOpen) return notOpen(mac.name);
    const said = await p.notes().ask({ mac: mac.id, signal, question: { what: 'look' } });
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

  /** Only the owner's selection goes to /policy/pending. */
  async function choices(a: Account, signal = NO_SIGNAL): Promise<ConnectionChoice[] | string> {
    const before = signedOf(a);
    const mac = macFor(before);
    if (mac === undefined) return NO_MAC;
    const said = await met(mac, signal);
    if (typeof said === 'string') return said;
    const there = said.accounts ?? [];
    if (there.length === 0) return NO_ACCOUNT;
    const others = store().readTx((r) => accountsOfOthers(r, a.id, mac.id));
    const accounts = there.filter((x) => !others.has(x.id));
    if (accounts.length === 0) return taken(mac.name);
    // A new Mac may have the very same ids. Only exact matches on the signed Mac are preselected.
    const prior = before?.mac.id === mac.id ? before : null;
    return notesChoices(p.mask, mac, said, others, prior);
  }

  /** Check the whole selection. A partial answer can never stand in for a missing account or folder. */
  function present(scope: NotesScope, said: NotesAnswer): boolean {
    const accounts = new Set(scope.accounts.map((x) => x.id));
    return (
      scope.accounts.every((x) => said.accounts?.some((y) => y.id === x.id)) &&
      (scope.folders?.every((x) => said.folders?.some((y) => y.id === x.id && accounts.has(y.account))) ??
        true)
    );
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
    const said = await signedLook(a, c, scope);
    if (typeof said === 'string') return 'server_unreachable';
    if (said.reason === 'refused' || said.reason === 'waiting') return 'host_permission';
    if (said.reason !== undefined) return 'server_unreachable';
    return present(scope, said) ? null : again(a);
  }

  return {
    ...{ id: APPLE_NOTES, name: 'Notes', aliases: ['Apple Notes'], group: 'apple', accountKind: APPLE_NOTES },
    ...{ route: 'built_in', signIn: 'mac_permission', registration: NOTES_GUIDE, note: SHEET },
    ...{ removeBy: REMOVE_BY, isOftenOff: true, isUntried: true },
    can: { reads: ["your notes in Apple's Notes"], asks: [] },

    async ownStep(a, c, step): Promise<OwnStep> {
      const scope = signedOf(a);
      if (step === MAC_STEP) {
        const mac = macFor(scope);
        if (mac === undefined) return { missing: NO_MAC };
        return mac.isOpen ? {} : { missing: notOpen(mac.name) };
      }
      if (scope !== null) {
        // The first signature is followed by proof. If that proof failed, even a new row is a repair.
        const { inForce, reason } = stateOf(a);
        if (inForce === 0 && reason === undefined) return {};
        if (macFor(scope)?.id === scope.mac.id) {
          const said = await signedLook(a, c, scope);
          if (typeof said !== 'string' && said.reason === undefined && present(scope, said)) return {};
        }
      }
      const found = await choices(a, c.signal);
      return typeof found === 'string' ? { at: MAC_STEP, missing: found } : { missing: SIGN_FIRST };
    },
    async choices(a) {
      if (a.paused || a.state === 'removing' || stateOf(a).guide !== NOTES_GUIDE) return [];
      const found = await choices(a);
      return typeof found === 'string' ? [] : found;
    },
    // Recheck the names before opening the sheet. After that, proof must use just the signed ids.
    async beforeStage({ key, value }) {
      const id = notesIn(key);
      const scope = scopeIn(value);
      if (id === null || scope === null) return;
      const a = store().readTx((r) => findRow(r, id));
      if (a?.kind !== APPLE_NOTES) return;
      if (a.paused || a.state === 'removing')
        throw new XinuError('invalid_argument', 'this connection to Notes is not available');
      const found = await choices(a);
      if (typeof found === 'string' || !matchesChoices(found, scope))
        throw new XinuError('invalid_argument', 'Check the names in Notes on your Mac and choose again.');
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
