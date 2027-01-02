import type { RouteId } from '@xinu/proto';

/**
 * What an app may ask of a try-out, and nothing else: to talk with its bots, and to look at and change what the copy holds
 * (R-569). Whatever is not here answers as if it were not there, so a new route is closed until somebody puts it here. Out
 * are who may speak to Xinu Bot, what is secret, where the owner is, files and folders of the owner, the real installation,
 * and "Pause everything", which would hold the copy and not the real bots.
 */
const OPEN: readonly RouteId[] = [
  ...(['GET /snapshot', 'GET /sync', 'GET /state', 'PUT /state/{key}', 'WS /stream'] as const),
  ...(['POST /blobs', 'POST /blobs/parts', 'POST /blobs/join', 'GET /blobs/{sha}'] as const),
  ...(['POST /threads', 'GET /threads/{id}/events', 'PUT /threads/{id}/place'] as const),
  ...(['GET /threads/{id}/file', 'POST /threads/{id}/reset', 'PUT /threads/{id}/model'] as const),
  ...(['POST /threads/{id}/messages', 'POST /runs/{id}/steer', 'POST /runs/{id}/cancel'] as const),
  ...(['POST /cards/{id}/answer', 'POST /cards/{id}/seen', 'GET /inbox', 'GET /setup'] as const),
  ...(['GET /views', 'GET /views/{id}', 'GET /views/{id}/revs', 'POST /views/{id}/act'] as const),
  ...(['POST /views/{id}/keep', 'POST /views/{id}/places', 'POST /views/{id}/bring-back'] as const),
  ...(['POST /views/{id}/simpler', 'POST /views/{id}/restore', 'DELETE /views/{id}'] as const),
  // A card can be shown and turned down. A yes needs a signature, and none goes in.
  ...(['POST /drafts/{id}/prepare', 'POST /actions/{id}/decision', 'POST /actions/{id}/resolve'] as const),
  ...(['POST /grants/{id}/revoke', 'GET /audit', 'GET /audit/head', 'GET /mandates'] as const),
  ...(['POST /mandates/pending', 'POST /mandates/confirm', 'POST /mandates/{id}/shrink'] as const),
  'POST /mandates/{id}/stop',
  ...(['GET /library/files', 'GET /tasks', 'GET /wishes', 'POST /tasks/{id}/cancel'] as const),
  ...(['GET /tasks/{bot}', 'GET /tasks/{bot}/{name}', 'DELETE /tasks/{bot}/{name}'] as const),
  ...(['POST /tasks/{bot}/{name}/undo', 'POST /tasks/{bot}/{name}/bring-back'] as const),
  'DELETE /tasks/{bot}/{name}/lines/{id}',
  ...(['GET /bots', 'GET /bots/{slug}', 'GET /starters', 'POST /bots', 'POST /bot-pictures'] as const),
  ...(['POST /bots/{slug}/files', 'POST /bots/{slug}/archive', 'DELETE /bots/{slug}'] as const),
  ...(['GET /home/file', 'POST /home/file', 'GET /home/history', 'POST /home/revert'] as const),
  ...(['GET /proposals', 'POST /proposals/{id}/resolve'] as const),
  ...(['GET /policy', 'POST /policy/pending', 'POST /policy/pending/{id}/decline'] as const),
  'POST /policy/confirm',
  ...(['GET /memory/search', 'POST /memory/forget', 'POST /memory/audience'] as const),
  ...(['POST /memory/facts', 'POST /memory/purge'] as const),
  ...(['POST /rules/{bot}/undo', 'POST /rules/{bot}/apply'] as const),
  ...(['GET /entities', 'POST /entities/{id}/merge', 'POST /entities/{id}/split'] as const),
  ...(['GET /entities/{id}/parts', 'POST /entities/{id}/voice'] as const),
  ...(['GET /trackers', 'GET /trackers/{space}/{slug}', 'POST /trackers/{space}/{slug}/records'] as const),
  ...(['POST /records/{id}/undo', 'GET /records/{id}/history'] as const),
  ...(['GET /wiki/{space}', 'GET /wiki/{space}/pages/{id}', 'GET /wiki/{space}/sources/{id}'] as const),
  ...(['POST /wiki/{space}/pages', 'POST /wiki/{space}/sources', 'POST /wiki/{space}/offer'] as const),
  'PUT /wiki/{space}/pages/{id}/lines/{line}',
  ...(['GET /automations', 'GET /automations/ready', 'POST /automations/ready/{id}'] as const),
  ...(['PUT /automations/{bot}/{slug}', 'POST /automations/{bot}/{slug}/state'] as const),
  ...(['POST /automations/enable', 'POST /automations/{bot}/{slug}/run'] as const),
  ...(['POST /reminders', 'POST /reminders/{bot}/{slug}/state', 'GET /reminders/upcoming'] as const),
  ...(['POST /reminders/held', 'POST /reminders/dayparts'] as const),
  ...(['GET /today', 'GET /attention/held', 'POST /attention/less'] as const),
  ...(['GET /finds', 'POST /finds/{id}/state', 'POST /finds/noticing'] as const),
  'GET /activity',
  ...(['GET /ways', 'POST /ways'] as const),
  ...(['GET /usage', 'GET /prices', 'GET /models', 'GET /models/usage', 'GET /models/picker'] as const),
  ...(['GET /models/choice', 'POST /models/choice', 'POST /models/agent', 'POST /models/automatic'] as const),
  ...(['GET /health', 'GET /features', 'POST /features/{id}'] as const),
];
const open: ReadonlySet<RouteId> = new Set(OPEN);
export const isInTry = (id: RouteId): boolean => open.has(id);
