import type { idMaker } from '../../ids.ts';
import type { AuditSink, Clock } from '../../ports.ts';
import type { OwnerSignedCheck } from '../../gateway/ports.ts';
import type { Revocations } from '../../ledger/port.ts';
import type { Tx } from '../../store/index.ts';
import type { Bots } from '../bots.ts';
import type { StoredGrants } from '../grants.ts';

/** What the parts of the mandates share. */
export interface MandateParts {
  clock: Clock;
  audit: AuditSink;
  bots: Bots;
  newId: ReturnType<typeof idMaker>;
  grants: () => Pick<StoredGrants, 'end'>;
  owner: () => OwnerSignedCheck | null;
  ledger: () => Pick<Revocations, 'stopped'> | null;
  /** Draws the card of an action again, whose offer holds a sheet that has changed. */
  redrawAction: (t: Tx, actionId: string) => void;
}
