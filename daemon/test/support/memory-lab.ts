import type { TestContext } from 'node:test';
import { Ledger } from '../../src/memory/ledger.ts';
import { predicateOf } from '../../src/memory/predicates.ts';
import type { Fact, NewFact, SpaceContext } from '../../src/memory/types.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import type { StoreOptions } from '../../src/store/index.ts';
import { NO_LABELS, type TempStore, tempStore } from './temp-store.ts';

export interface LedgerLab extends TempStore {
  ledger: Ledger;
  fact(f: Partial<NewFact>): NewFact;
  keep(f: Partial<NewFact>): ReturnType<Ledger['write']>;
  facts(where?: string): Fact[];
}

/** The real store with the ledger over it, and facts of an invented person. */
export function ledgerLab(t: TestContext, o: Partial<StoreOptions> = {}): LedgerLab {
  const s = tempStore(t, o);
  const redactor = new PatternRedactor();
  const ledger = new Ledger({
    ...{
      clock: s.clock,
      redactor: () => redactor,
      newId: s.newId,
      zone: () => 'UTC',
      arrived: () => undefined,
    },
  });
  const lab = s as LedgerLab;
  lab.ledger = ledger;
  lab.fact = (f) => {
    const predicate = f.predicate ?? 'role';
    return {
      ...{
        kind: 'fact',
        scope: 'space:work',
        space: 'work',
        subject: 'Ilse Brandt',
        predicate,
        value: 'partner',
      },
      ...{ validFrom: s.clock.now(), origin: 'owner', labels: NO_LABELS, knownTo: null, knownBy: 'rule' },
      ...{ sensitive: predicateOf(predicate)?.sensitive != null, unsure: false, source: 'msg_1' },
      ...f,
    };
  };
  lab.keep = (f) => s.store.tx((tx) => ledger.write(tx, lab.fact(f)));
  lab.facts = (where = '1') =>
    s.store.readTx((r) =>
      r
        .prepare(`SELECT id FROM facts WHERE ${where} ORDER BY n`)
        .all()
        .map((x) => ledger.read(r, String(x['id'])) as Fact),
    );
  return lab;
}

/** A run of a bot in a space, as L11 describes one. */
export const contextOf = (
  o: { bot?: string; space?: string; threadId?: string; askedBy?: string | null; peers?: string[] } = {},
): SpaceContext => {
  const { bot = 'one', space = 'work', threadId = 'thr_1', askedBy = null, peers = [] } = o;
  return {
    ...{ bot, space, threadId, askedBy },
    scopes: () => [
      ...['owner', `space:${space}`, `bot:${bot}@${space}`, `thread:${threadId}`].map((scope) => ({
        ...{ scope, reads: ['fact' as const, 'note' as const, 'journal' as const] },
      })),
      ...peers.map((p) => ({ scope: `bot:${p}@${space}`, reads: ['note' as const] })),
    ],
  };
};
