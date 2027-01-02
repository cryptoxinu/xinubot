import { ROUTES, type RouteId, type RouteInfo } from '@xinu/proto';
import { BASE } from '@xinu/proto/wire';

export interface Match {
  id: RouteId;
  route: RouteInfo;
  params: Record<string, string>;
  /** Where the route is one of the try-out: the copy that is meant, and its path there. */
  inTry?: InTry;
}
export interface InTry {
  id: string;
  path: string;
}

const TABLE = Object.entries(ROUTES).map(([id, route]) => ({
  id: id as RouteId,
  route: route,
  parts: route.path.split('/').slice(1),
}));

const literals = (parts: readonly string[]): number => parts.filter((p) => !p.startsWith('{')).length;

/**
 * Under this path every route is one of the try-out (L95), and the same rules say who may call it. It names the copy, and
 * the app signs its path: so what was meant for one copy never goes into the next.
 */
const IN_TRY = new RegExp(`^${BASE}/try/on/([0-9a-f]{8})/`);

/** As `findRoute`, for a path with its query. */
export function findAnywhere(method: string, url: string): Match | null {
  const [start = '', id] = IN_TRY.exec(url) ?? [];
  const inTry = id === undefined ? undefined : { id, path: `${BASE}/${url.slice(start.length)}` };
  const match = findRoute(method, (inTry?.path ?? url).split('?')[0] ?? '');
  return match === null || inTry === undefined ? match : { ...match, inTry };
}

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
