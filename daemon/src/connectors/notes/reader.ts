import type { ConnectionChoice, FoundNote, NotesAnswer, NotesFolder } from '@xinu/proto';
import { ConnectionError } from '../../connections/oauth.ts';
import { findRow } from '../../connections/rows.ts';
import type { Account } from '../../connections/types.ts';
import { XinuError } from '../../errors.ts';
import type { NotesQuestion, OwnerNotes } from '../../gateway/notes.ts';
import { sameJson } from '../../policy/case.ts';
import { type NotesScope, scopeValue } from '../../policy/notes-items.ts';
import type { Clock } from '../../ports.ts';
import type { Store } from '../../store/index.ts';
import { type AccountWork, accountsOf } from '../shared/account-work.ts';
import type { MaskSecrets } from '../shared/mask.ts';
import { notesChoices } from './choices.ts';
import { APPLE_NOTES, accountsOfOthers, signedScope } from './signing.ts';

/** The rows of `Tool.notYet` that say why the notes cannot be read now. */
export type Why = 'mac_away' | 'mac_asks' | 'notes_closed' | 'private_talk';
const cannot = (row: Why, what: string): XinuError => new XinuError('unsupported', what, { notYet: row });

const MINUTE = 60_000;
function since(ms: number): string {
  const [minutes, hours, days] = [ms / MINUTE, ms / (60 * MINUTE), ms / (24 * 60 * MINUTE)].map(Math.floor);
  const some = (n: number, of: string): string => `${n} ${of}${n === 1 ? '' : 's'} ago`;
  if ((days ?? 0) > 0) return some(days ?? 0, 'day');
  if ((hours ?? 0) > 0) return some(hours ?? 0, 'hour');
  return (minutes ?? 0) > 0 ? some(minutes ?? 0, 'minute') : 'a moment ago';
}

export interface ReaderParts {
  clock: Clock;
  store: () => Store;
  notes: () => OwnerNotes;
  work: AccountWork;
}
/** Who asks: the talk, and what ends the question. */
export interface Asker {
  threadId: string;
  signal: AbortSignal;
  binding: number;
}
type Bare = Omit<NotesQuestion, 'accounts' | 'folders'>;

/** The notes that the owner has signed for, asked of the one Mac that the signature names. Nothing is kept here. */
export class NotesReader {
  readonly #p: ReaderParts;

  constructor(p: ReaderParts) {
    this.#p = p;
  }

  /** The connections of a space that have worked. */
  accounts(space: string): Account[] {
    return this.#p
      .store()
      .readTx((r) => accountsOf(r, APPLE_NOTES, space).filter((a) => (a.connection?.inForce ?? 0) > 0));
  }
  /** One of another space is not there, which is all that is told of it. */
  row(id: string, space: string): Account {
    const a = this.#p.store().readTx((r) => findRow(r, id));
    if (a?.kind !== APPLE_NOTES || a.space !== space || a.state === 'removing')
      throw new XinuError('not_found', 'there is no such connection to Notes');
    return a;
  }
  scope(a: Account, expected?: NotesScope): NotesScope {
    const scope = this.#p.store().readTx((r) => signedScope(r, a.id));
    // Losing a signature during a read ends this question. There is no sign-in to wait for.
    if (expected !== undefined && (scope === null || !sameJson(scopeValue(expected), scopeValue(scope))))
      throw new XinuError('superseded', 'which notes may be read changed during this question');
    if (scope === null) throw new ConnectionError('setup_incomplete');
    return scope;
  }

  /** What the Mac says, without anything that lies outside of what was signed. */
  ask(a: Account, question: Bare, by: Asker): Promise<NotesAnswer> {
    return this.#p.work.at(
      a,
      async (c) => {
        const scope = this.scope(a);
        const { accounts, folders } = scope;
        const scoped = {
          ...question,
          accounts: accounts.map((x) => x.id),
          ...(folders === undefined ? {} : { folders: folders.map((f) => f.id) }),
        };
        const said = await this.#said(a, scope, scoped, { ...by, signal: c.signal ?? by.signal });
        return onlySigned(said, scope);
      },
      { signal: by.signal, binding: by.binding },
    );
  }

  /** Consent needs all names to spot collisions, but only the signed accounts can supply candidates. */
  look(
    a: Account,
    by: Asker,
    mask: MaskSecrets,
  ): Promise<{ scope: NotesScope; rows: ConnectionChoice[]; folders: NotesFolder[] }> {
    return this.#p.work.at(
      a,
      async (c) => {
        const scope = this.scope(a);
        const said = await this.#said(a, scope, { what: 'look' }, { ...by, signal: c.signal ?? by.signal });
        const { mac, taken } = this.#p.store().readTx((r) => ({
          mac: this.#p
            .notes()
            .macs(r)
            .find((m) => m.id === scope.mac.id),
          taken: accountsOfOthers(r, a.id, scope.mac.id),
        }));
        if (mac === undefined) throw new ConnectionError('setup_incomplete');
        const rows = notesChoices(mask, mac, said, taken, null);
        const ids = new Set(scope.accounts.map((x) => x.id));
        const folders = (said.folders ?? []).filter((f) => ids.has(f.account));
        return { scope, rows, folders };
      },
      { signal: by.signal, binding: by.binding },
    );
  }

  async #said(
    a: Account,
    scope: NotesScope,
    question: NotesQuestion,
    { threadId, signal }: Pick<Asker, 'threadId' | 'signal'>,
  ): Promise<NotesAnswer> {
    const { mac } = scope;
    const checkScope = (): void => {
      this.scope(a, scope);
    };
    const said = await this.#p.notes().ask({ mac: mac.id, threadId, signal, question, checkScope });
    // Even a refusal belongs to the selection the Mac was asked about.
    checkScope();
    const { name } = mac;
    switch (said) {
      case 'stopped':
        throw new XinuError('tool_failed', 'it was stopped');
      case 'private':
        throw cannot('private_talk', `This talk is kept from ${name}, where your notes are.`);
      case 'away':
      case 'left':
        throw cannot(
          'mac_away',
          `Your notes are read on ${name}, and Xinu Bot is not open there.${this.#seen(mac.id)}`,
        );
      case 'late':
        throw cannot('mac_away', `Your notes are read on ${name}, and Notes there did not answer in time.`);
      default:
    }
    const { reason } = said;
    if (reason === undefined) return said;
    switch (reason) {
      case 'refused':
        throw new ConnectionError('host_permission');
      case 'waiting':
        throw cannot('mac_asks', `macOS on ${name} asks you whether Xinu Bot may use Notes.`);
      case 'closed':
        throw cannot('notes_closed', `Notes did not open on ${name}.`);
      case 'gone':
        throw new XinuError(
          'not_found',
          question.what === 'get'
            ? 'there is no such note among those that the owner lets you read: find it again'
            : 'there is no such folder among those that the owner lets you read: `folders` lists them',
        );
      case 'failed':
        throw new XinuError('tool_failed', `Notes on ${name} did not answer as it should. Try once more`);
    }
  }
  #seen(mac: string): string {
    const at = this.#p.store().readTx(
      (r) =>
        this.#p
          .notes()
          .macs(r)
          .find((m) => m.id === mac)?.seenAt ?? 0,
    );
    return at === 0 ? '' : ` It was last there ${since(Math.max(0, this.#p.clock.now() - at))}.`;
  }
}

/** The Mac was told where it may look. What it brings from elsewhere is not passed on either (R-640). */
function onlySigned(said: NotesAnswer, { accounts, folders }: NotesScope): NotesAnswer {
  const isOurs = (account: string, folder: string): boolean =>
    accounts.some((a) => a.id === account) && (folders?.some((f) => f.id === folder) ?? true);
  const notes = said.notes?.filter((n: FoundNote) => isOurs(n.account, n.folder));
  const isCut = said.notes !== undefined && notes?.length !== said.notes.length;
  const { text, ...rest } = said;
  return {
    ...rest,
    ...(said.accounts === undefined
      ? {}
      : { accounts: said.accounts.filter((x) => accounts.some((a) => a.id === x.id)) }),
    ...(said.folders === undefined
      ? {}
      : { folders: said.folders.filter((f: NotesFolder) => isOurs(f.account, f.id)) }),
    ...(notes === undefined ? {} : { notes }),
    // Text belongs to the one note beside it.
    ...(text === undefined || isCut || notes?.length !== 1 ? {} : { text }),
  };
}
