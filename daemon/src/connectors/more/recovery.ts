import type { Json, JsonObject } from '@xinu/proto';
import { ConnectionError } from '../../connections/oauth.ts';
import type { Reader } from '../../engine/rows.ts';
import { watchedBy } from '../../scheduler/triggers/rows.ts';
import type { Look } from '../../scheduler/triggers/port.ts';
import { isObject } from '../shared/api-reader.ts';
import { Unavailable } from './request.ts';

const DAY = 86_400_000;
const checkpoint = (state: Json): JsonObject => (isObject(state) ? state : {});
function began(s: JsonObject) {
  const confirmation = s['confirmationSince'];
  const poll = s['since'];
  return typeof confirmation === 'number' ? confirmation : typeof poll === 'number' ? poll : null;
}
/** The next ordinary poll, checkpoint and single reminder all belong to the signed watch. */
export function nextIssueCheck(state: Json): number | null {
  if (!isObject(state) || typeof state['next'] !== 'number') return null;
  const since = began(state);
  return since !== null && !state['told'] ? Math.min(state['next'], since + DAY) : state['next'];
}

/** Only an outage, not the normal interval between polls, also postpones a confirmation. */
export function coolingDown(state: Json, now: number): boolean {
  const s = checkpoint(state);
  return typeof s['since'] === 'number' && typeof s['next'] === 'number' && now < s['next'];
}
/** A second watch and the quiet-account check use the same account's allowance. */
export function retryAt(r: Reader, name: string, account: string, now: number): number | null {
  let next = 0;
  for (const row of watchedBy(r, `registered:${name}`)) {
    if (row.accountId !== account || row.state === null) continue;
    const state = JSON.parse(row.state) as Json;
    if (coolingDown(state, now)) next = Math.max(next, Number(checkpoint(state)['next']));
  }
  return next || null;
}
export function resumeAfter(error: unknown, signal: AbortSignal, now: number): number {
  if (signal.aborted || !(error instanceof ConnectionError) || error.reason !== 'server_unreachable')
    throw error;
  return error instanceof Unavailable ? error.resumeAt(now) : now + 300000;
}

/** Merge into the live watch. A concurrent poll may have moved its checkpoint or extended the delay. */
export function delayed(state: Json, now: number, next: number, confirmation: boolean): JsonObject {
  const old = checkpoint(state);
  const since = typeof old['since'] === 'number' ? old['since'] : now;
  const until = coolingDown(old, now) ? Number(old['next']) : 0;
  return {
    ...old,
    since,
    next: Math.max(next, until),
    ...(confirmation ? { confirmationSince: began(old) ?? now } : {}),
  };
}
export function confirmedAgain(state: Json): Json {
  const old = checkpoint(state);
  if (typeof old['confirmationSince'] !== 'number') return state;
  const updated = { ...old };
  delete updated['confirmationSince'];
  if (typeof updated['since'] !== 'number') delete updated['told'];
  return updated;
}
function reminder(look: Look, now: number): Look {
  const s = checkpoint(look.state);
  const since = began(s);
  if (since === null || s['told'] || now - since < DAY) return look;
  return {
    ...look,
    state: { ...s, told: true },
    tells: [
      ...(look.tells ?? []),
      'The issue service has not answered a check for a day. I kept my place and will keep trying.',
    ],
  };
}
export async function resilientLook(
  state: Json,
  now: () => number,
  signal: AbortSignal,
  read: () => Promise<Look>,
): Promise<Look> {
  const old = checkpoint(state);
  if (coolingDown(old, now())) return reminder({ state: old, firings: [] }, now());
  try {
    const look = await read();
    // A working list endpoint alone cannot settle an unanswered confirmation.
    if (typeof old['confirmationSince'] !== 'number') return look;
    return reminder(
      {
        ...look,
        state: {
          ...checkpoint(look.state),
          confirmationSince: old['confirmationSince'],
          told: old['told'] === true,
        },
      },
      now(),
    );
  } catch (error) {
    const at = now();
    return reminder({ state: delayed(old, at, resumeAfter(error, signal, at), false), firings: [] }, at);
  }
}
