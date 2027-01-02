import type { Json, JsonObject, RouteId } from '@xinu/proto';
import type { RouteInput } from '../routes.ts';

/**
 * R-530: while the question about a device is open, that device can do nothing that "This was not me" could not take
 * back. What each route that changes something is for it meanwhile:
 *
 * - `back`: the tap takes it back.
 * - `own`: it is about the device itself, or nothing of it stays.
 * - `named`: no code takes it back, so it is noted with the device, and the card says it.
 * - `refused`: it waits for the owner's word.
 * - `kept`: the same, for what a bot reads later in every talk, and what the owner set for Automatic. One that was paired
 *   at Xinu Host waits for nothing, so what it did there is noted for the card.
 */
export type Way = 'back' | 'own' | 'named' | 'refused' | 'kept';

/** These come before a device is known, or from a service. */
type Unpaired =
  | 'POST /pair/complete'
  | 'POST /hello'
  | 'POST /pair/successor'
  | 'POST /recovery/proof'
  | 'POST /hooks/{hook}';
/** What only reads is a GET. */
export type Changing = Exclude<RouteId, `GET ${string}` | Unpaired>;

/** Every such route by name, so that a new one does not compile before somebody has decided. */
export const WHILE_ASKED: Readonly<Record<Changing, Way>> = {
  // Talk, and what comes of it.
  'POST /threads': 'named',
  'POST /threads/{id}/messages': 'back',
  'PUT /threads/{id}/place': 'named',
  'POST /threads/{id}/reset': 'named',
  'PUT /threads/{id}/model': 'named',
  // What was said in the talk would go to another company, and nothing brings it back.
  'POST /messages/{id}/second-opinion': 'refused',
  'POST /runs/{id}/steer': 'back',
  'POST /runs/{id}/cancel': 'named',
  'POST /tasks/{id}/cancel': 'refused',
  'POST /cards/{id}/answer': 'named',
  'POST /cards/{id}/notify': 'own',
  'POST /cards/{id}/seen': 'own',
  'POST /text-orders/{id}/sign': 'refused',
  'POST /text-orders/{id}/revoke': 'named',
  'POST /drafts/{id}/prepare': 'refused',
  'POST /views/{id}/act': 'named',
  // What the owner keeps, and how it looks, is theirs to say, and a bot learns from it.
  'POST /views/{id}/keep': 'refused',
  'POST /views/{id}/places': 'refused',
  'POST /views/{id}/bring-back': 'refused',
  'POST /views/{id}/simpler': 'refused',
  'DELETE /views/{id}': 'refused',
  'POST /views/{id}/restore': 'refused',
  'POST /blobs': 'back',
  'POST /blobs/parts': 'back',
  'POST /blobs/join': 'back',
  // Of an unsent text the last one goes; the order of the bots and the marks of what was read are named.
  'PUT /state/{key}': 'named',
  // What is allowed. A signature of the device is not the owner's word yet (`held.ts`), and its "no" is named.
  'POST /actions/{id}/decision': 'named',
  'POST /actions/{id}/resolve': 'refused',
  'POST /accounts/{id}/x-looked': 'refused',
  'POST /grants/{id}/revoke': 'named',
  // Nothing of it could be put back: to open a folder again takes the owner's signature.
  'POST /folders/{id}/close': 'refused',
  'POST /limits/raise': 'refused',
  'POST /policy/pending': 'back',
  'POST /policy/pending/{id}/decline': 'named',
  'POST /policy/confirm': 'refused',
  // What it asks for, the tap takes back from one that was paired at Xinu Host. Less of a mandate, or its end, is named.
  'POST /mandates/pending': 'refused',
  'POST /mandates/confirm': 'refused',
  'POST /mandates/{id}/shrink': 'named',
  'POST /mandates/{id}/stop': 'named',
  // Nothing takes a call back.
  'POST /calls/{id}/sign': 'refused',
  'POST /calls/choice': 'refused',
  'POST /calls/number': 'refused',
  'POST /calls/line/offer': 'refused',
  'POST /calls/line': 'refused',
  // It only ends what goes on by itself.
  'POST /calls/line/off': 'named',
  'POST /calls/answering/offer': 'refused',
  'POST /calls/answering': 'refused',
  'POST /calls/answering/off': 'named',
  'POST /pause': 'named',
  'POST /resume': 'refused',
  'POST /host/readiness/{id}/leave': 'refused',
  'POST /host/restart/prepare': 'refused',
  'POST /restore/seen': 'refused',
  'POST /restore/staging': 'refused',
  'PUT /restore/staging/{name}': 'refused',
  'POST /restore/staging/place': 'refused',
  'POST /restore/staging/close': 'refused',
  'POST /prices': 'refused',
  // Bots, their files and what is proposed.
  'POST /bot-pictures': 'refused',
  'POST /bots': 'refused',
  'POST /shared-bots/preview': 'own',
  'POST /shared-bots': 'refused',
  'POST /bots/{slug}/files': 'kept',
  'POST /bots/{slug}/archive': 'named',
  'DELETE /bots/{slug}': 'refused',
  'POST /home/file': 'kept',
  'POST /home/revert': 'refused',
  'POST /bots/{slug}/shipped/{version}/undo': 'refused',
  'POST /imports': 'refused',
  'POST /imports/{id}/keep': 'refused',
  'POST /imports/{id}/stop': 'refused',
  'DELETE /extensions/{id}': 'refused',
  // A "no". It accepts none.
  'POST /proposals/{id}/resolve': 'named',
  'POST /models/choice': 'back',
  'POST /models/agent': 'back',
  'POST /models/everyone/preview': 'own',
  'POST /models/everyone/apply': 'back',
  'POST /models/everyone/undo': 'named',
  // What Automatic may take, and the sign-ins that cost money, are the owner's alone. Of the sign-ins the audit log keeps
  // which device it was, as what is done there goes on after the answer.
  'POST /models/automatic': 'kept',
  'POST /models/allow': 'refused',
  'PUT /models/leaves': 'refused',
  'POST /models/leaves/less': 'refused',
  'POST /models/doors/{id}': 'refused',
  'POST /models/sign-ins/{id}': 'refused',
  'DELETE /models/sign-ins/{id}': 'refused',
  // What a bot was taught. The way back of a task waits like that of a file.
  'DELETE /tasks/{bot}/{name}': 'refused',
  'DELETE /tasks/{bot}/{name}/lines/{id}': 'refused',
  'POST /tasks/{bot}/{name}/undo': 'refused',
  'POST /tasks/{bot}/{name}/bring-back': 'refused',
  'POST /rules/{bot}/undo': 'refused',
  'POST /rules/{bot}/apply': 'kept',
  // What is known.
  'POST /memory/facts': 'kept',
  'POST /memory/audience': 'back',
  'POST /memory/forget': 'named',
  'POST /memory/purge': 'refused',
  'POST /vault/items/{id}/put-back': 'refused',
  'POST /vault/items/{id}/use': 'refused',
  'POST /vault/items/{id}/edge': 'refused',
  'POST /vault/items/{id}/forget': 'refused',
  'POST /vault/throw-away': 'refused',
  'POST /vault/save': 'refused',
  'POST /vault/setup': 'refused',
  'POST /vault/device': 'refused',
  'POST /vault/items/{id}/choice': 'refused',
  'POST /vault/ask': 'refused',
  'POST /vault/locks': 'refused',
  'POST /vault/rekey': 'refused',
  'POST /vault/show': 'refused',
  'POST /secrets/vault': 'refused',
  'POST /secrets/once/{id}': 'refused',
  // What the owner writes into a tracker counts as their word, and every bot of the space reads it later.
  'POST /trackers/{space}/{slug}/records': 'refused',
  'POST /records/{id}/undo': 'refused',
  // Devices, and what they hold.
  'POST /devices/enrol': 'back',
  // Of itself and of what came in through it alone: `Newcomers.mayEnd`.
  'POST /devices/{id}/revoke': 'own',
  'POST /devices/{id}/stop': 'own',
  // A device in question is not the owner's yet: it opens nothing, and says of nobody else's try what it was.
  'POST /lock/unlock': 'refused',
  'POST /lock/settings': 'refused',
  'POST /lock/pin': 'refused',
  'POST /lock/face-failed': 'own',
  'POST /lock/requests/{id}': 'refused',
  'POST /lock/attempts/{id}/block': 'refused',
  'POST /lock/attempts/{id}/known': 'refused',
  'POST /devices/{id}/drop-approval': 'own',
  'POST /devices/continuity': 'own',
  'POST /push/register': 'own',
  'POST /push/unfollow': 'own',
  // Such a phone is never asked where it is.
  'POST /place/answers': 'own',
  // Nor is such a Mac asked for a note.
  'POST /today/device': 'refused',
  'POST /notes/answers': 'own',
  'POST /meetings/answers': 'own',
  // What such a Mac says that it heard would be read by a bot. Its app keeps it until the owner has answered.
  'POST /meetings': 'refused',
  'POST /meetings/{id}/lines': 'refused',
  'POST /meetings/{id}/end': 'refused',
  'POST /files/answers': 'own',
  // Only lines that this daemon has signed.
  'POST /sync/ledger': 'own',
  // One that is there it replaces not, and a new one waits aside at Xinu Host. What belongs to a connection is refused.
  'POST /secrets/{name}': 'named',
  'WS /stream': 'own',
  'WS /notices': 'own',
  // It is a line and no more: such a Mac may do nothing before the owner has signed that on another device (R-683).
  'WS /node': 'own',
  'WS /computer/{id}': 'refused',
  'WS /calls/{id}/sound': 'refused',
  'POST /computers/{id}/start': 'refused',
  'POST /computers/{id}/stop': 'refused',
  // The work of a bot in a lent Mac ends. Nothing of it stays, and the owner can lend it again.
  'POST /nodes/{id}/end': 'own',
  // Connections: whose account it is, only the owner can say.
  'POST /accounts': 'refused',
  'DELETE /accounts/{id}': 'refused',
  'POST /accounts/{id}/oauth/start': 'refused',
  'POST /accounts/{id}/oauth/finish': 'refused',
  'POST /accounts/{id}/reauth': 'refused',
  'POST /accounts/{id}/pause': 'refused',
  'POST /accounts/{id}/stage': 'refused',
  'POST /secrets/stage/{stageId}/{field}': 'refused',
  'DELETE /secrets/stage/{stageId}': 'refused',
  'POST /accounts/{id}/fill': 'refused',
  'POST /accounts/{id}/code-source': 'refused',
  'DELETE /accounts/{id}/code-source': 'refused',
  // The program of a plan is the owner's to put in place, as a sign-in above is, so a device in question waits (L39).
  'POST /runtime/install/{runtime}': 'kept',
  // A bot reads the numbers later, and a day replaces the one that was there. To switch them on again takes a signature.
  'POST /health-days': 'refused',
  'PUT /health-days/kinds': 'refused',
  'POST /health-days/off': 'refused',
  // The house: what was switched is named. How it is set up waits.
  'POST /house/act': 'named',
  'POST /house/read': 'own',
  'POST /house/find': 'own',
  'POST /house/pair': 'refused',
  'DELETE /house/devices/{id}': 'refused',
  'POST /house/scenes': 'refused',
  // What a camera sees is for the owner's eyes. That a view has closed is said by whoever had it open.
  'POST /house/look': 'refused',
  'POST /house/look/{id}/open': 'refused',
  'DELETE /house/look/{id}': 'own',
  'POST /house/act/signed': 'refused',
  'POST /house/parts/{id}/choice': 'refused',
  'POST /house/parts/{id}/camera': 'refused',
  'POST /house/network': 'refused',
  'POST /house/network/no': 'refused',
  // Who is home, what a rule says and a try of it are the owner's own.
  'POST /house/presence': 'refused',
  'PATCH /house/rules/{bot}/{slug}': 'refused',
  'POST /house/rules/{bot}/{slug}/try': 'refused',
  'POST /house/remove': 'refused',
  'POST /house/parts/{id}/no-heat': 'refused',
  'PATCH /house/parts/{id}': 'refused',
  'PATCH /house/rooms/{id}': 'refused',
  'PATCH /house/groups/{id}': 'refused',
  'DELETE /house/groups/{id}': 'refused',
  'PATCH /house/candidates/{id}': 'refused',
  // The way to this Mac for every device, and what it costs. How it stands can be read.
  'PUT /link/choice': 'refused',
  'PUT /link/relay': 'refused',
  'POST /link/more': 'refused',
  // Where the owner's phone is, is not for a device that may be somebody else's.
  'PUT /owner-place': 'refused',
  'DELETE /owner-place': 'refused',
  // It takes all of a space along.
  'POST /exports': 'refused',
  'POST /exports/{id}/saved': 'refused',
  'DELETE /exports/{id}': 'refused',
  // On whose computer all of this runs, and whether the owner leaves it.
  'POST /installation/notice': 'refused',
  'POST /installation/ready': 'refused',
  'POST /installation/retire': 'refused',
  'POST /backup/relay/carried': 'refused',
  // A new set can push an older one out.
  'POST /backup/run': 'refused',
  'POST /backup/test': 'refused',
  // Work that begins by itself. To pause one or switch it off is named; what a reminder says, a bot reads in every talk.
  'POST /automations/ready/{id}': 'refused',
  'PUT /automations/{bot}/{slug}': 'refused',
  'POST /automations/{bot}/{slug}/state': 'named',
  'POST /systems/{bot}/{slug}/state': 'named',
  'POST /systems/{bot}/{slug}/steps/{step}/run': 'refused',
  'POST /automations/enable': 'refused',
  'POST /automations/{bot}/{slug}/run': 'refused',
  // Whoever holds it can start that work from any program on this Mac.
  'POST /automations/{bot}/{slug}/hooks/{hook}/key': 'refused',
  'POST /reminders': 'refused',
  'POST /reminders/{bot}/{slug}/state': 'kept',
  // Which firings this device says itself while Xinu Host cannot be reached.
  'POST /reminders/held': 'own',
  // Which phone makes a sound, and for what.
  'POST /alarms': 'refused',
  // Which alarms stand on this device.
  'POST /alarms/state': 'own',
  // When every later "in the morning" of the owner is.
  'POST /reminders/dayparts': 'refused',
  // What makes no sound any more, the owner would not hear of.
  'POST /attention/less': 'refused',
  // It puts a thing away for good, or makes a reminder or a draft of it.
  'POST /finds/{id}/state': 'refused',
  // Off, the owner would hear of nothing any more that the bot finds.
  'POST /finds/noticing': 'refused',
  // What the owner says of how they decide holds for every bot.
  'POST /ways': 'refused',
  // Which build runs, and with which data. What a way back has put aside is there once.
  'POST /update/start': 'refused',
  'POST /update/back': 'refused',
  'POST /update/again': 'refused',
  'DELETE /update/tonight': 'refused',
  'POST /try': 'refused',
  'DELETE /try': 'refused',
  'POST /features/{id}': 'refused',
  'DELETE /update/aside/{id}': 'refused',
  // No part serves these yet. The lane that does decides, and takes back or names what it lets through.
  'POST /entities/{id}/merge': 'refused',
  'POST /entities/{id}/split': 'refused',
  'POST /entities/{id}/voice': 'refused',
  'POST /wiki/{space}/pages': 'refused',
  'POST /wiki/{space}/offer': 'refused',
  'POST /wiki/{space}/sources': 'refused',
  'PUT /wiki/{space}/pages/{id}/lines/{line}': 'refused',
};

/**
 * What a device is told only when it is the owner's (R-564), as the page where they sign in to a plan of theirs (R-729).
 * Every other route that only reads waits for nothing.
 */
const TOLD_TO_THE_OWNER: ReadonlySet<RouteId> = new Set<RouteId>([
  ...(['GET /restore', 'GET /restore/staging', 'GET /secrets/once/{id}'] as const),
  ...(['GET /exports', 'GET /exports/preview', 'GET /exports/{id}', 'GET /exports/{id}/file'] as const),
  // All of the owner's data, sealed as it is.
  ...(['GET /backup/relay', 'GET /backup/relay/{name}'] as const),
]);

/** The way of a route, or null for one that changes nothing. One that is not in the table waits as well. */
export function wayOf(route: RouteId): Way | null {
  if (TOLD_TO_THE_OWNER.has(route)) return 'refused';
  if (Object.hasOwn(WHILE_ASKED, route)) return WHILE_ASKED[route as Changing];
  return route.startsWith('GET ') ? null : 'refused';
}

/** What a device did while it was asked about: the route, and which thing it was, never what it said. */
export interface Deed {
  route: Changing;
  /** An id or a name. Empty where the route is about one thing alone. */
  what: string;
}

/** The deed in an answered request. Null: there is nothing to say of it later. */
export function deedOf(route: RouteId, q: RouteInput, response: Json): Deed | null {
  const way = wayOf(route);
  if (way !== 'back' && way !== 'named' && way !== 'kept') return null;
  // It notes for itself, before the value goes, and whether that waits aside.
  if (route === 'POST /secrets/{name}') return null;
  const [body, said] = [q.body, response] as (JsonObject | null)[];
  const text = (v: Json | undefined): string => (typeof v === 'string' ? v : '');
  const what = ((): string => {
    if (route === 'POST /memory/forget')
      return `${body?.['undo'] === undefined ? '' : UNDONE}${text(said?.['tombstoneId'])}`;
    if (route === 'POST /memory/audience') return text(said?.['auditId']);
    if (route === 'POST /threads') return text((said?.['thread'] as JsonObject | undefined)?.['id']);
    return Object.values(q.params).join('/');
  })();
  return { route: route as Changing, what };
}
/** Stands before the name of a key that waits aside at Xinu Host. */
export const ASIDE = 'aside:';
/** Stands before the id of a forget that was taken back. */
export const UNDONE = 'undone:';
const OF_CONNECTION = /^connector\.(acc_[0-9A-HJKMNP-TV-Z]{26})$/;
/** The account whose secrets have this name, or null for any other name. */
export const connectionOf = (name: string): string | null => OF_CONNECTION.exec(name)?.[1] ?? null;
