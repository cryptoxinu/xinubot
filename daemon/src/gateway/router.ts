import { ROUTES, type RouteId, type RouteInfo } from '@xinu/proto';
import { BASE } from '@xinu/proto/wire';

export interface Match {
  id: RouteId;
  route: RouteInfo;
  params: Record<string, string>;
}

const TABLE = Object.entries(ROUTES).map(([id, route]) => ({
  id: id as RouteId,
  route: route,
  parts: route.path.split('/').slice(1),
}));

const literals = (parts: readonly string[]): number => parts.filter((p) => !p.startsWith('{')).length;

/** The route of an address, or null. A fixed word wins over a parameter in the same place. */
export function findRoute(method: string, path: string): Match | null {
  if (!path.startsWith(`${BASE}/`)) return null;
  const given = path.slice(BASE.length + 1).split('/');
  let best: (typeof TABLE)[number] | null = null;
  for (const row of TABLE) {
    if (row.route.method !== method || row.parts.length !== given.length) continue;
    if (!row.parts.every((p, i) => p.startsWith('{') || p === given[i])) continue;
    if (best === null || literals(row.parts) > literals(best.parts)) best = row;
  }
  if (best === null) return null;
  const params: Record<string, string> = {};
  for (const [i, p] of best.parts.entries()) {
    if (!p.startsWith('{')) continue;
    let value: string;
    try {
      value = decodeURIComponent(given[i] ?? '');
    } catch {
      return null;
    }
    if (value === '' || value.length > 128 || !/^[\w.:@-]+$/.test(value)) return null;
    params[p.slice(1, -1)] = value;
  }
  return { id: best.id, route: best.route, params };
}
