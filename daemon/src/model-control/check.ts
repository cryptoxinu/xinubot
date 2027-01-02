import type { Labels } from '@xinu/proto';
import type { Roster } from '../bots/roster.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { Visibility, hidden } from '../gateway/private.ts';
import type { ContextPolicy, ModelControl, ModelInfo, ModelRef } from '../models/types.ts';
import { contextPolicy } from '../runtime/provider-check.ts';
import { NONE } from '../tools/labels.ts';
import { HEADROOM_PCT } from './balanced.ts';
import { sameRef } from './labels.ts';
import { AUTOMATIC, type Place, type Role, type Scope, type Selection } from './types.ts';

/** As many as the file of a bot takes. */
const MAX_REFS = 10;

/** The same choice in one form, so that two that say the same are the same. */
export function tidy({ refs, mode, effort, headroomPct = HEADROOM_PCT }: Selection): Selection {
  if (effort !== undefined && (mode !== 'fixed' || refs.length !== 1))
    throw new XinuError('invalid_argument', 'choose one model for this effort', { field: 'effort' });
  if (mode === 'automatic' && refs.length === 0) return AUTOMATIC;
  return {
    refs: refs.map(({ provider, model, profile }) => ({
      ...{ provider, model },
      ...(profile === undefined ? {} : { profile }),
    })),
    mode,
    ...(mode === 'balanced' ? { headroomPct } : {}),
    ...(effort === undefined ? {} : { effort }),
  };
}

export interface Checks {
  control: () => ModelControl;
  roster: () => Roster | null;
}

/** The place that a request names, for a device that may see it. */
export function placeOf(
  r: Reader,
  o: Checks,
  q: { scope: Scope | 'automation'; id?: string; role: Role },
  deviceId: string,
): Place {
  const { scope, id = '', role } = q;
  if (scope === 'automation')
    throw new XinuError(
      ...(['unsupported', 'the model of an automation is part of it: change the automation'] as const),
    );
  if (scope === 'everyone') return { scope, id: '', role };
  if (id === '') throw new XinuError('invalid_argument', `a choice for a ${scope} names it`, { field: 'id' });
  if (scope === 'thread') {
    const there = r.prepare('SELECT 1 AS n FROM threads WHERE id = ?').get([id]);
    if (there === undefined || !new Visibility(r, deviceId).thread(id)) return hidden('thread');
  }
  if (scope === 'bot' && (o.roster()?.find(r, id) ?? null) === null)
    throw new XinuError('not_found', 'there is no such bot', { bot: id });
  if (scope !== 'message') return { scope, id, role };
  // By its own id once it is there, before that by the operation with which this device will send it.
  if (!id.startsWith('msg_')) return { scope, id: `${deviceId}:${id}`, role };
  const row = r.prepare('SELECT device_id, client_op_id, thread_id FROM messages WHERE id = ?').get([id]);
  if (row === undefined || !new Visibility(r, deviceId).thread(String(row['thread_id'])))
    return hidden('message');
  if (row['device_id'] === null || row['client_op_id'] === null)
    throw new XinuError('unsupported', 'this message was not sent by you');
  return { scope, id: `${String(row['device_id'])}:${String(row['client_op_id'])}`, role };
}

/** The message at such a place, once it is there. */
export function messageAt(r: Reader, id: string): { threadId: string; isTaken: boolean } | null {
  const row = r
    .prepare('SELECT thread_id, run_id FROM messages WHERE device_id = ? AND client_op_id = ?')
    .get([id.slice(0, 30), id.slice(31)]);
  return row === undefined ? null : { threadId: String(row['thread_id']), isTaken: row['run_id'] !== null };
}
export function threadAt(r: Reader, id: string): { bot: string; space: string } | null {
  const row = r.prepare('SELECT bot, space FROM threads WHERE id = ?').get([id]);
  return row === undefined ? null : { bot: String(row['bot']), space: String(row['space']) };
}

/** What a talk holds by now. */
export function labelsOf(r: Reader, threadId: string | undefined): Labels {
  const row =
    threadId === undefined ? undefined : r.prepare('SELECT labels FROM threads WHERE id = ?').get([threadId]);
  return row === undefined ? NONE : (JSON.parse(String(row['labels'])) as Labels);
}
/** What a model has to be allowed to see here: the content of the space, and in a talk all that this one holds. */
export const policyAt = (r: Reader, w: { threadId?: string; space: string }): ContextPolicy =>
  contextPolicy(labelsOf(r, w.threadId), w.space);

/** The spaces in which a choice at this place would count. Empty: nobody can say yet. */
function spacesOf(r: Reader, o: Checks, { scope, id }: Place): string[] {
  const roster = o.roster();
  switch (scope) {
    case 'thread':
      return [threadAt(r, id)?.space ?? []].flat();
    case 'message':
      return [threadAt(r, messageAt(r, id)?.threadId ?? '')?.space ?? []].flat();
    case 'bot':
      return roster?.find(r, id)?.rights.spaces ?? [];
    case 'space':
      return [id];
    case 'everyone':
      return [...new Set(roster?.all(r).flatMap((b) => (b.state === 'active' ? b.rights.spaces : [])) ?? [])];
  }
}

/** Refuses what nobody could use there. What only cannot be used now is a choice like any other. */
export function checkChoice(r: Reader, o: Checks, place: Place, { refs, mode, effort }: Selection): void {
  if (mode === 'automatic') {
    if (refs.length > 0)
      throw new XinuError('invalid_argument', 'Automatic chooses itself, so nothing is named', {
        field: 'refs',
      });
    return;
  }
  if (refs.length === 0 || refs.length > MAX_REFS)
    throw new XinuError('invalid_argument', `a choice names 1 to ${MAX_REFS} models`, { field: 'refs' });
  if (refs.some((x, i) => refs.findIndex((y) => sameRef(x, y)) < i))
    throw new XinuError('invalid_argument', 'a choice names each model once', { field: 'refs' });
  const spaces = spacesOf(r, o, place);
  const threadId =
    place.scope === 'thread'
      ? place.id
      : place.scope === 'message'
        ? messageAt(r, place.id)?.threadId
        : undefined;
  for (const ref of refs) {
    const found = offered(o.control(), ref);
    if (found.length === 0)
      throw new XinuError('invalid_argument', `no sign-in of yours offers ${ref.model}`, { field: 'refs' });
    if (effort !== undefined && !found.every((m) => m.efforts.includes(effort)))
      throw new XinuError('invalid_argument', 'this model does not offer that effort', { field: 'effort' });
    if (place.role === 'vision' && !found.some((m) => m.capabilities.includes('images')))
      throw new XinuError('invalid_argument', `${ref.model} cannot see pictures`, { field: 'refs' });
    const may = (policy: ContextPolicy): boolean =>
      o
        .control()
        .choices([ref], policy)
        .some((c) => c.skipped?.why !== 'policy');
    const mayBeUsed = (space: string): boolean => may(contextPolicy(NONE, space));
    if (spaces.length > 0 && !spaces.some(mayBeUsed))
      throw new XinuError('provider_not_allowed', `${spaces.join(' and ')} may not use ${ref.model}`, {
        spaces,
      });
    if (threadId !== undefined && !spaces.every((space) => may(policyAt(r, { threadId, space }))))
      throw new XinuError('provider_not_allowed', `what is in this talk may not go to ${ref.model}`, {
        spaces,
      });
  }
}
/** What each sign-in that this names says of the model. */
function offered(control: ModelControl, ref: ModelRef): ModelInfo[] {
  return control
    .profiles()
    .filter((p) => p.provider === ref.provider && (ref.profile === undefined || p.profile === ref.profile))
    .flatMap((p) => control.models(p.profile).filter((m) => m.model === ref.model));
}
