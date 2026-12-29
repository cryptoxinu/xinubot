import type { Json } from '@xinu/proto';
import { ConnectionError } from '../../connections/oauth.ts';
import type { Look } from '../../scheduler/triggers/port.ts';
import { isObject } from '../shared/api-reader.ts';
import { Unavailable } from './request.ts';

const DAY = 86_400_000;
/** The next ordinary poll, checkpoint and single reminder all belong to the signed watch. */
export function nextIssueCheck(state: Json): number | null {
  if (!isObject(state) || typeof state['next'] !== 'number') return null;
  const since = state['since'];
  return typeof since === 'number' && !state['told'] ? Math.min(state['next'], since + DAY) : state['next'];
}
export async function resilientLook(
  state: Json,
  now: number,
  signal: AbortSignal,
  read: () => Promise<Look>,
): Promise<Look> {
  const old = isObject(state) ? state : {};
  let next = old['next'];
  const since = typeof old['since'] === 'number' ? old['since'] : now;
  if (typeof next !== 'number' || now >= next || typeof old['since'] !== 'number') {
    try {
      return await read();
    } catch (error) {
      if (signal.aborted || !(error instanceof ConnectionError) || error.reason !== 'server_unreachable')
        throw error;
      next = error instanceof Unavailable ? error.resumeAt(now) : now + 300000;
    }
  }
  const tell = !old['told'] && now - since >= DAY;
  return {
    firings: [],
    state: { ...old, next, since, told: old['told'] === true || tell },
    ...(tell
      ? { tells: ['The issue service has not answered for a day. I kept my place and will keep trying.'] }
      : {}),
  };
}
