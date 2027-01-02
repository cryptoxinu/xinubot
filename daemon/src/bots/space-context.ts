import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Store } from '../store/index.ts';
import { withheldDocuments } from '../tools/files/attachments.ts';
import type { Roster } from './roster.ts';
import { providersOf } from './space-files.ts';

export interface SpaceAccount {
  id: string;
  kind: string;
  label: string;
  state: string;
  paused: boolean;
}
export interface SpaceProvider {
  slug: string;
  kind: 'model' | 'search' | 'reader';
  value: Readonly<Record<string, unknown>>;
}
export interface MemoryScope {
  scope: string;
  reads: ('fact' | 'note' | 'journal')[];
}

/**
 * Everything of one space that a run may reach. It is made from the row of the run and never from what a model says.
 * Each call throws `policy_blocked` with the reason `left_space` once the bot no longer works in the space.
 */
export interface SpaceContext {
  readonly space: string;
  readonly bot: string;
  readonly threadId: string;
  /** Of a run that another bot asked for: that bot. What a sensitive thing may be told follows from both (S4). */
  readonly askedBy: string | null;
  accounts(): SpaceAccount[];
  /** `not_found` for an account of the other space too. */
  account(id: string): SpaceAccount;
  providers(kind: SpaceProvider['kind']): SpaceProvider[];
  scopes(): MemoryScope[];
  /** Documents of these scopes that this run may not read all the same: files that it was not given (1203). */
  withheld(): string[];
}

declare module '../host.ts' {
  interface PortMap {
    spaceContext: { of(runId: string): SpaceContext };
  }
}

export class SpaceContexts {
  readonly #store: () => Store;
  readonly #roster: Roster;

  constructor(store: () => Store, roster: Roster) {
    this.#store = store;
    this.#roster = roster;
  }

  of(runId: string): SpaceContext {
    const store = this.#store();
    const roster = this.#roster;
    const row = store.readTx((r) =>
      r
        .prepare(
          `SELECT runs.bot, runs.space, runs.thread_id, parent.bot AS asked_by
           FROM runs LEFT JOIN runs AS parent ON parent.id = runs.parent_id WHERE runs.id = ?`,
        )
        .get([runId]),
    );
    if (row === undefined) throw new XinuError('not_found', 'no such run');
    const [bot, space, threadId] = [String(row['bot']), String(row['space']), String(row['thread_id'])];
    /** Read again at each use: the owner may take the space from the bot while the run is at work. */
    const inSpace = <T>(fn: (r: Reader) => T): T =>
      store.readTx((r) => {
        const found = roster.find(r, bot);
        if (found?.state !== 'active' || !found.rights.spaces.includes(space))
          throw new XinuError('policy_blocked', 'the bot does not work in this space any more', {
            ...{ reason: 'left_space', bot, space },
          });
        return fn(r);
      });
    inSpace(() => undefined);
    const askedBy = typeof row['asked_by'] === 'string' && row['asked_by'] !== bot ? row['asked_by'] : null;
    // A site where the owner signs in is not among them: who may know of it is asked where it is opened (1340).
    const accounts = (r: Reader): SpaceAccount[] =>
      r
        .prepare(
          `SELECT id, kind, label, state, paused FROM accounts WHERE space = ? AND kind NOT IN ('provider', 'site') ORDER BY id`,
        )
        .all([space])
        .map((a) => ({
          ...{ id: String(a['id']), kind: String(a['kind']), label: String(a['label']) },
          ...{ state: String(a['state']), paused: a['paused'] === 1 },
        }));
    return {
      ...{ space, bot, threadId, askedBy },
      accounts: () => inSpace(accounts),
      account(id) {
        const found = inSpace(accounts).find((a) => a.id === id);
        if (found === undefined) throw new XinuError('not_found', 'no such account');
        return found;
      },
      providers: (kind) =>
        inSpace((r) => providersOf(r, space)).flatMap(({ slug, value }) => {
          const v = value as Record<string, unknown>;
          return v['kind'] === kind ? [{ slug, kind, value: v }] : [];
        }),
      scopes: () => inSpace((r) => scopesOf(r, roster, { bot, space, threadId })),
      withheld: () => inSpace((r) => withheldDocuments(r, { runId, threadId, space })),
    };
  }
}

function scopesOf(
  r: Reader,
  roster: Roster,
  { bot, space, threadId }: Pick<SpaceContext, 'bot' | 'space' | 'threadId'>,
): MemoryScope[] {
  const all: MemoryScope['reads'] = ['fact', 'note', 'journal'];
  const peers = (roster.find(r, bot)?.rights.peers ?? []).filter((slug) => {
    const peer = slug === bot ? null : roster.find(r, slug);
    return peer?.state === 'active' && peer.rights.spaces.includes(space);
  });
  return [
    ...['owner', `space:${space}`, `bot:${bot}@${space}`, `thread:${threadId}`].map((scope) => ({
      scope,
      reads: [...all],
    })),
    ...peers.map((slug) => ({ scope: `bot:${slug}@${space}`, reads: ['note' as const] })),
  ];
}
