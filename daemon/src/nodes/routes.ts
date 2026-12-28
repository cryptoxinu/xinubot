import type { NodeView, NodesAnswer } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { type RouteInput, mount } from '../routes.ts';
import type { NodeInfo } from './ports.ts';
import type { Registry } from './registry.ts';
import { HOUSE_OFF, MAY_NOTHING, NO_NETWORK_YET, isAway, isElsewhere, isThere } from './words.ts';

/** The page of the further Macs. It asks none of them anything: what each said last is here. */
export function mountNodes(registry: Registry): void {
  mount<RouteInput, NodesAnswer>('GET /nodes', {
    handle: (t) => ({
      status: 200,
      response: { open: registry.isOpen, nodes: registry.list(t).map((n) => viewOf(registry, t, n)) },
    }),
  });
}

function viewOf(registry: Registry, r: Reader, { id, name, online, lastSeenAt }: NodeInfo): NodeView {
  const signed = registry.houseOf(r, id);
  const { seen } = registry.hostOf(id);
  const mark = seen === null || seen === 'unknown' ? null : seen.mark;
  const canHouse = registry.can(id, 'house');
  const is = signed !== null && mark === signed.mark;
  const line = !online
    ? isAway
    : !canHouse
      ? HOUSE_OFF
      : seen === 'unknown'
        ? NO_NETWORK_YET
        : signed === null
          ? MAY_NOTHING
          : is
            ? isThere(signed.name)
            : isElsewhere(signed.name);
  return {
    ...{ id, name, online, lastSeenAt, line, canHouse: canHouse && mark !== null },
    ...(mark === null ? {} : { here: mark }),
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
