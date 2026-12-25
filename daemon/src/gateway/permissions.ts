import type { DeviceKind, RouteId } from '@xinu/proto';

/**
 * What a route is for. `read` and `talk` are open to a command line, `less` is what takes power away, `key` needs an
 * approval key, `write` is every other change.
 */
type Use = 'open' | 'read' | 'talk' | 'less' | 'write' | 'key' | 'ledger' | 'node';

/** Every route by name, so that a new one does not compile before somebody has decided. */
const USES: Readonly<Record<RouteId, Use>> = {
  'POST /pair/complete': 'open',
  'GET /pair/status': 'open',
  'POST /hello': 'open',
  'POST /pair/successor': 'open',
  'POST /hooks/{hook}': 'open',
  'GET /snapshot': 'read',
  'GET /sync': 'read',
  'POST /sync/ledger': 'ledger',
  'GET /state': 'read',
  'PUT /state/{key}': 'write',
  'GET /backup': 'read',
  // A command line may start a backup or a test too: neither gives or changes anything (L34).
  'POST /backup/run': 'less',
  'POST /backup/test': 'less',
  'WS /stream': 'read',
  'WS /node': 'node',
  'POST /threads': 'talk',
  'GET /threads/{id}/events': 'read',
  'POST /threads/{id}/reset': 'talk',
  'PUT /threads/{id}/model': 'write',
  'POST /threads/{id}/messages': 'talk',
  'POST /runs/{id}/steer': 'talk',
  'POST /runs/{id}/cancel': 'talk',
  // A command line answers a `question` or a `notice` only: `mayAnswer`.
  'POST /cards/{id}/answer': 'talk',
  'POST /cards/{id}/notify': 'write',
  'POST /cards/{id}/seen': 'talk',
  'POST /drafts/{id}/prepare': 'write',
  'GET /views/{id}': 'read',
  // It starts a run with nothing typed, so a command line is not let through.
  'POST /views/{id}/act': 'write',
  // A deny needs no key; any other decision does, and the gateway looks for it in the body.
  'POST /actions/{id}/decision': 'less',
  'POST /actions/{id}/resolve': 'key',
  'POST /grants/{id}/revoke': 'less',
  'POST /limits/raise': 'key',
  'GET /audit': 'read',
  'GET /audit/head': 'read',
  'GET /inbox': 'read',
  'GET /setup': 'read',
  'GET /tasks': 'read',
  'POST /tasks/{id}/cancel': 'write',
  'GET /tasks/{bot}': 'read',
  'GET /tasks/{bot}/{name}': 'read',
  // Each makes a bot do less, or brings back what the owner said: the device key is enough (R-387).
  'DELETE /tasks/{bot}/{name}': 'write',
  'POST /tasks/{bot}/{name}/undo': 'write',
  'POST /tasks/{bot}/{name}/bring-back': 'write',
  'DELETE /tasks/{bot}/{name}/lines/{id}': 'write',
  'POST /rules/{bot}/undo': 'write',
  'POST /rules/{bot}/apply': 'write',
  'GET /bots': 'read',
  'GET /bots/{slug}': 'read',
  'POST /bots/{slug}/files': 'write',
  'POST /bots/{slug}/archive': 'write',
  'DELETE /bots/{slug}': 'write',
  'GET /home/file': 'read',
  'POST /home/file': 'write',
  'GET /home/history': 'read',
  'POST /home/revert': 'write',
  'POST /imports': 'write',
  'GET /imports/{id}': 'read',
  'GET /extensions': 'read',
  'DELETE /extensions/{id}': 'write',
  'GET /proposals': 'read',
  'POST /proposals/{id}/resolve': 'write',
  'GET /policy': 'read',
  'POST /policy/pending': 'write',
  'POST /policy/pending/{id}/decline': 'less',
  'POST /policy/confirm': 'key',
  'GET /memory/search': 'read',
  'POST /memory/forget': 'write',
  'POST /memory/audience': 'write',
  'POST /memory/facts': 'write',
  'POST /memory/purge': 'key',
  'GET /entities': 'read',
  'POST /entities/{id}/merge': 'write',
  'POST /entities/{id}/split': 'write',
  'POST /entities/{id}/voice': 'write',
  'GET /trackers/{space}/{slug}': 'read',
  'POST /trackers/{space}/{slug}/records': 'write',
  'GET /wiki/{space}': 'read',
  'GET /wiki/{space}/pages/{id}': 'read',
  'GET /wiki/{space}/sources/{id}': 'read',
  'POST /wiki/{space}/pages': 'write',
  'POST /wiki/{space}/sources': 'write',
  'PUT /wiki/{space}/pages/{id}/lines/{line}': 'write',
  'POST /records/{id}/undo': 'write',
  'GET /records/{id}/history': 'read',
  'GET /automations': 'read',
  'PUT /automations/{bot}/{slug}': 'write',
  'POST /automations/{bot}/{slug}/state': 'write',
  'POST /automations/enable': 'key',
  'POST /automations/{bot}/{slug}/run': 'write',
  'GET /accounts': 'read',
  'POST /accounts': 'write',
  'DELETE /accounts/{id}': 'write',
  'POST /accounts/{id}/oauth/start': 'write',
  'POST /accounts/{id}/oauth/finish': 'write',
  'POST /accounts/{id}/reauth': 'write',
  'POST /accounts/{id}/pause': 'less',
  'GET /usage': 'read',
  'GET /models': 'read',
  'GET /prices': 'read',
  'POST /prices': 'write',
  'GET /models/choice': 'read',
  'POST /models/choice': 'write',
  'POST /models/everyone/preview': 'write',
  'POST /models/everyone/apply': 'write',
  'POST /models/everyone/undo': 'write',
  'GET /models/usage': 'read',
  'GET /health': 'read',
  'POST /pause': 'less',
  'POST /resume': 'key',
  // Blobs stand with the read routes in the table of L02, uploads included.
  'POST /blobs': 'read',
  'GET /blobs/{sha}': 'read',
  'POST /devices/continuity': 'write',
  'POST /push/register': 'write',
  'WS /computer/{id}': 'write',
  'POST /secrets/{name}': 'write',
  // Each rewrites or removes what the owner said, so it is a tap in an app.
  'POST /vault/items/{id}/put-back': 'write',
  'POST /vault/items/{id}/use': 'write',
  'POST /vault/items/{id}/forget': 'write',
  'POST /vault/save': 'write',
  'GET /vault/items': 'read',
  'GET /vault/items/{id}': 'read',
  // Only a device that opens it with a key of its own gets it, so no command line does.
  'GET /vault/items/{id}/envelope': 'write',
  'POST /vault/items/{id}/choice': 'write',
  'POST /vault/setup': 'key',
  'POST /vault/device': 'key',
  'POST /secrets/vault': 'write',
  'GET /devices': 'read',
  'POST /devices/enrol': 'key',
  'POST /devices/{id}/revoke': 'less',
  'POST /devices/{id}/drop-approval': 'less',
  'GET /house': 'read',
  'POST /house/act': 'write',
  'POST /house/read': 'write',
  'POST /house/find': 'write',
  'POST /house/pair': 'write',
  'DELETE /house/devices/{id}': 'write',
  'POST /house/scenes': 'write',
  'POST /house/remove': 'key',
  'POST /house/parts/{id}/no-heat': 'key',
  'PATCH /house/parts/{id}': 'write',
  'PATCH /house/rooms/{id}': 'write',
  'PATCH /house/groups/{id}': 'write',
  'PATCH /house/candidates/{id}': 'write',
};

/**
 * What takes power away works between sides of any age, and with it the ledger, which comes first after a restore. The
 * form of these requests never changes (R-334, SEC-343). Of the decisions it is the deny alone.
 */
export const LASTING: ReadonlySet<RouteId> = new Set<RouteId>([
  'POST /sync/ledger',
  'POST /runs/{id}/cancel',
  'POST /tasks/{id}/cancel',
  'POST /actions/{id}/decision',
  'POST /grants/{id}/revoke',
  'POST /accounts/{id}/pause',
  'POST /pause',
  'POST /devices/{id}/revoke',
  'POST /devices/{id}/drop-approval',
]);

const APP: ReadonlySet<Use> = new Set<Use>(['read', 'talk', 'less', 'write', 'key', 'ledger']);
const KINDS: Readonly<Record<DeviceKind, ReadonlySet<Use>>> = {
  phone: APP,
  mac: APP,
  cli: new Set<Use>(['read', 'talk', 'less', 'ledger']),
  node: new Set<Use>(['node']),
};

/** Whether a device of this kind may call the route at all. The default is to refuse. */
export function mayCall(kind: DeviceKind, route: RouteId): boolean {
  return KINDS[kind].has(USES[route]);
}

/** Phone and Mac show the owner what they sign and report presence; a command line does neither. */
export const isApp = (kind: DeviceKind): boolean => kind === 'phone' || kind === 'mac';
