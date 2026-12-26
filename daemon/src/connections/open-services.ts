import type { JsonObject } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Tx } from '../store/index.ts';
import { settleCards } from './cards.ts';
import { identityKey } from './identity.ts';
import type { Parts } from './parts.ts';
import { descriptorNamed } from './registry.ts';
import { allRows, changeRow, insertRow, stateOf } from './rows.ts';
import type { Account, ConnectionDescriptor, Identity } from './types.ts';

/** `new`: the owner was never asked, or took it away. `off`: he has switched it off, and only he switches it on. */
export type OpenState = 'on' | 'off' | 'new';

/**
 * The services that answer everybody, such as a weather forecast. Each is one row under Connections for all spaces, and
 * that row is its switch: without one that works nothing is asked (SEC-410).
 */
export class OpenServices {
  readonly #p: Pick<Parts, 'clock' | 'newId' | 'audit'>;

  constructor(p: Pick<Parts, 'clock' | 'newId' | 'audit'>) {
    this.#p = p;
  }

  state(r: Reader, id: string): OpenState {
    const rows = rowsOf(r, id);
    if (rows.some((a) => a.paused)) return 'off';
    return rows.some((a) => a.state === 'ok') ? 'on' : 'new';
  }

  /** The owner has said yes, by a tap or by the choice that he signed. `by`: his device, if it was a tap. */
  turnOn(t: Tx, id: string, by?: string): void {
    const d = openOne(id);
    const { clock, newId } = this.#p;
    const state = this.state(t, id);
    if (state === 'on') return;
    if (state === 'off') throw new XinuError('paused', 'the owner has switched this off');
    const now = clock.now();
    const row =
      rowsOf(t, id)[0] ??
      insertRow(t, clock, {
        ...{ id: newId('acc'), space: 'personal', kind: d.accountKind, label: d.name, config: {} },
        connection: { service: id, inForce: 0, since: now, deadlines: [] },
      });
    const who = identityOfOpen(d);
    changeRow(t, clock, row.id, {
      ...{ state: 'ok', identityKey: identityKey(t, who) },
      connection: { inForce: Math.max(1, stateOf(row).inForce), reason: undefined, lastCheck: now },
    });
    settleCards(t, clock);
    this.#p.audit()?.append(t, {
      kind: 'sign_in',
      body: { account: row.id, service: id, ...(by === undefined ? { because: 'full_access' } : { by }) },
    });
  }

  /** What is kept beside the switch, such as the owner's usual town. It goes with the row. */
  kept(r: Reader, id: string): JsonObject {
    return rowsOf(r, id)[0]?.config ?? {};
  }
  keep(t: Tx, id: string, config: JsonObject): void {
    const [row] = rowsOf(t, id);
    if (row !== undefined) changeRow(t, this.#p.clock, row.id, { config });
  }
}

const rowsOf = (r: Reader, id: string): Account[] =>
  allRows(r).filter((a) => a.connection?.service === id && a.state !== 'removing');

function openOne(id: string): ConnectionDescriptor {
  const d = descriptorNamed(id);
  if (d?.isOpen !== true) throw new XinuError('invalid_argument', 'this is no service without an account');
  return d;
}

/** There is one of each, whoever asks, so a second row for another space is refused like the same account twice. */
export const identityOfOpen = (d: Pick<ConnectionDescriptor, 'id' | 'name'>): Identity => ({
  ...{ service: d.id, principal: 'everybody', shown: d.name },
});
