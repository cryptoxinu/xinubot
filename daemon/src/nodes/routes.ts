import type { JsonObject, NodeView, NodesAnswer, Operation } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { type RouteInput, mount } from '../routes.ts';
import type { NodeInfo } from './ports.ts';
import type { Registry } from './registry.ts';
import {
  HOUSE_OFF,
  MAY_BE_LENT,
  MAY_NOTHING,
  NO_NETWORK_YET,
  isAway,
  isElsewhere,
  isLent,
  isThere,
} from './words.ts';

/** The page of the further Macs. It asks none of them anything: what each said last is here. */
export function mountNodes(registry: Registry): void {
  mount<RouteInput, NodesAnswer>('GET /nodes', {
    handle: (t) => ({
      status: 200,
      response: { open: registry.isOpen, nodes: registry.list(t).map((n) => viewOf(registry, t, n)) },
    }),
  });
  // Said twice it does the same, and there is nothing to end in a Mac that is not lent.
  mount<RouteInput<Operation>, JsonObject>('POST /nodes/{id}/end', {
    prepare: (q) => registry.endLent(q.params['id'] ?? ''),
    handle: () => ({ status: 200, response: {} }),
  });
}

function viewOf(registry: Registry, r: Reader, { id, name, online, lastSeenAt }: NodeInfo): NodeView {
  const signed = registry.houseOf(r, id);
  const { seen } = registry.hostOf(id);
  const mark = seen === null || seen === 'unknown' ? null : seen.mark;
  const canHouse = registry.can(id, 'house');
  const is = signed !== null && mark === signed.mark;
  const { desks } = registry;
  const [mayLend, canLend, lent] = [desks.may(r, id), desks.can(id), registry.lentNow(id)];
  const ofHouse = (): string => {
    if (!canHouse) return HOUSE_OFF;
    if (seen === 'unknown') return NO_NETWORK_YET;
    if (signed === null) return MAY_NOTHING;
    return is ? isThere(signed.name) : isElsewhere(signed.name);
  };
  const isForWork = signed === null && (mayLend.desk || mayLend.shell);
  const line = !online ? isAway : lent !== null ? isLent(lent) : isForWork ? MAY_BE_LENT : ofHouse();
  return {
    ...{ id, name, online, lastSeenAt, line, canHouse: canHouse && mark !== null },
    ...(mark === null ? {} : { here: mark }),
    ...(desks.isOpen ? { canLend, mayLend } : {}),
    ...(lent === null ? {} : { lent }),
    ...(signed === null ? {} : { house: { name: signed.name, isThere: is, devices: devicesOf(r, id) } }),
  };
}

const devicesOf = (r: Reader, home: string): number =>
  Number(
    r
      .prepare(
        'SELECT count(*) AS n FROM house_devices d JOIN house_links l ON l.id = d.link_id WHERE l.home = ?',
      )
      .get([home])?.['n'] ?? 0,
  );
