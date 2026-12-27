import { XinuError } from '../errors.ts';
import type { Tx } from '../store/index.ts';
import type { Attempt, Attempts, By, Pending, Staged } from './attempt.ts';
import { ConnectionError } from './oauth.ts';
import type { Parts } from './parts.ts';
import { descriptorNow } from './registry.ts';
import type { Removals } from './remove.ts';
import { insertRow, partRows, rowOf, stampOf, type Stamp, stateOf } from './rows.ts';
import type { Taking } from './take.ts';
import { Transfer } from './transfer.ts';
import type { Account, Choice, SignInAnswer } from './types.ts';
import { nameOf } from './words.ts';

/** What the owner chose, carried out (rule 47). */
export class Choosing {
  readonly #p: Parts;
  readonly #removals: Removals;
  readonly #attempts: Attempts;
  readonly #taking: Taking;
  readonly #transfer: Transfer;

  constructor(p: Parts, o: { removals: Removals; attempts: Attempts; taking: Taking }) {
    this.#p = p;
    [this.#removals, this.#attempts, this.#taking] = [o.removals, o.attempts, o.taking];
    this.#transfer = new Transfer(p, o);
  }

  /** The choice that waits, for the one who was asked. It works once, whatever follows. */
  claimed(rootId: string, choiceId: string, by: By): { attempt: Attempt; pending: Pending } {
    const attempt = this.#attempts.of(rootId);
    const pending = attempt?.choice;
    const isMine = attempt?.by.deviceId === by.deviceId && pending?.id === choiceId;
    if (attempt === undefined || pending === undefined || pending === null || !isMine)
      throw new XinuError('conflict', 'there is nothing to choose any more');
    attempt.choice = null;
    this.#attempts.drop(attempt);
    return { attempt, pending };
  }

  /** The owner has signed for the service, so what waited comes into force. */
  async signed(attempt: Attempt, x: Staged): Promise<void> {
    const isBack = await this.#taking.waits(attempt.rootId);
    if (isBack) throw new XinuError('conflict', 'the signature was taken back');
    const { from } = x;
    const { status } =
      from === undefined ? await this.#taking.take(attempt, x) : await this.#transfer.to(attempt, x, from);
    if (status === 'connected') return;
    // The other connection changed meanwhile. Nobody waits for a question now, so the owner signs in again.
    attempt.choice = null;
    this.#attempts.drop(attempt);
    throw new ConnectionError('already_connected');
  }

  async chosen(attempt: Attempt, x: Pending, choice: Choice, by: By): Promise<SignInAnswer> {
    const { claim } = x;
    const { rootId } = attempt;
    if (choice === 'cancel') throw new ConnectionError('denied_by_owner');
    if (claim.kind === 'looks_like') {
      const space = choice === 'move' ? claim.space : undefined;
      return this.#taking.take(attempt, x, space);
    }
    if (claim.kind === 'elsewhere') {
      if (choice === 'move') return this.#transfer.to(attempt, x, claim);
      // The one that exists stays, and the row that was begun goes with the access it was given.
      await this.#removals.forgetNew(rootId);
      return { status: 'connected' };
    }
    if (claim.kind !== 'another') throw new XinuError('conflict', 'there is nothing to choose any more');
    if (choice === 'keep') {
      await this.#attempts.cameToNothing(attempt, x);
      return { status: 'connected' };
    }
    const made = this.#p.store().tx((t) => {
      const root = rowOf(t, rootId);
      this.#taking.guard(root.space, stateOf(root).service);
      return this.#twin(t, root, attempt.parts);
    });
    const { root, ids, parts, stamp } = made;
    const ofNew = <T>(m: ReadonlyMap<string, T>) => new Map([...m].map(([id, v]) => [ids.get(id) ?? id, v]));
    const other = { ...attempt, by, root, rootId: root.id, parts, stamp };
    this.#attempts.sharing.enter(other);
    try {
      // What the proof has read was for the row of the first, which stays as it is.
      const its = { ...x, allowed: ofNew(x.allowed), uses: ofNew(x.uses), keep: undefined };
      return await this.#taking.take(other, its);
    } catch (e) {
      await this.#removals.forgetNew(root.id);
      throw e;
    } finally {
      this.#attempts.over(other);
    }
  }

  /** Rows of their own for the account that turned out to be another one, in the same space. */
  #twin(
    t: Tx,
    root: Account,
    parts: readonly string[],
  ): { root: Account; parts: string[]; stamp: Stamp; ids: Map<string, string> } {
    const { clock, newId } = this.#p;
    const ids = new Map<string, string>();
    const made = [root, ...partRows(t, root.id).filter((x) => parts.includes(x.id))].map((from) => {
      const id = newId('acc');
      ids.set(from.id, id);
      const c = stateOf(from);
      const rest = Object.fromEntries(
        Object.entries(from.config).filter(([k]) => !['connection', 'pushedAt'].includes(k)),
      );
      const own = descriptorNow(from)?.another?.(t);
      const row = insertRow(t, clock, {
        ...{ id, space: from.space, kind: from.kind, label: nameOf(from), config: own?.config ?? rest },
        connection: {
          ...{ service: c.service, inForce: 0, since: clock.now(), deadlines: [] },
          ...(c.suite === undefined ? {} : { suite: ids.get(root.id) ?? '' }),
          // Every connector keeps its name: that of the person alone would not say what it is.
          ...(own === undefined ? {} : { named: true }),
        },
      });
      own?.made(t, row);
      return row;
    });
    const [first = root, ...others] = made;
    return {
      ...{ root: first, stamp: stampOf(made), ids },
      parts: (others.length === 0 ? [first] : others).map((x) => x.id),
    };
  }
}
