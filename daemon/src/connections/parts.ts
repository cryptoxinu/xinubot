import type { AuditSink, Clock } from '../ports.ts';
import type { EngineSignals } from '../engine/types.ts';
import type { idMaker } from '../ids.ts';
import type { Logger } from '../log.ts';
import type { Grants } from '../policy/types.ts';
import type { Store, Tx } from '../store/index.ts';
import type { Bundles } from './bundle.ts';
import type { ClientDocument } from './client-metadata.ts';
import type { TokenAddress } from './oauth.ts';
import type { AskService } from './types.ts';

/**
 * Automations that wait for a connection (L19a). A hold has the cause `account:<id>` and ends with that connection alone:
 * what the owner, a restore or another account stopped stays stopped (rule 23).
 */
export interface AccountHolds {
  hold(t: Tx, accountId: string): void;
  release(t: Tx, accountId: string): void;
}

/** What the files of this folder share. */
export interface Parts {
  clock: Clock;
  store: () => Store;
  log: () => Logger;
  newId: ReturnType<typeof idMaker>;
  ask: AskService;
  tokens: TokenAddress;
  bundles: Bundles;
  document: ClientDocument;
  signals: () => EngineSignals | null;
  grants: () => Grants | null;
  audit: () => AuditSink | null;
  holds: () => AccountHolds | null;
}
