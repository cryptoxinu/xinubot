import type { BotRecord, FeatureState } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { Registry } from '../registry.ts';
import type { Tx } from '../store/index.ts';
import { FEATURES, type Feature, type FeatureId } from './list.ts';

/** In place of a bot: what holds for all of them. No bot is called so. */
const ALL = '';

export const startsOn = (start: Feature['start'], bot: string): boolean =>
  typeof start === 'string' ? start === 'on' : start.bot === bot;

type KeptOff = (r: Reader, id: FeatureId, bot: string) => boolean;
const gate = new Registry<'gate', KeptOff>('what keeps the parts on trial off');
/** In `wire`, once: when a part is off whatever the switches say. */
export const keepOffWhen = (fn: KeptOff): void => gate.add('gate', fn);

/**
 * Whether a bot may use a part that is on trial. It is asked at each use, so that "off" holds from the next step of a run.
 * What the owner has said of one bot goes before what they have said of all, and that before the start. It only narrows:
 * whoever gets a yes here still needs every right, rule and signature.
 */
export function isOn(r: Reader, id: FeatureId, bot: string): boolean {
  if (gate.get('gate')?.(r, id, bot) === true) return false;
  const row = r
    .prepare('SELECT is_on FROM feature_switches WHERE feature = ? AND bot IN (?, ?) ORDER BY bot DESC')
    .get([id, bot, ALL]);
  return row === undefined ? startsOn(FEATURES[id].start, bot) : row['is_on'] === 1;
}

/** What a bot is told, so that it can tell the owner. */
export const offText = (id: FeatureId): string =>
  `"${FEATURES[id].name}" is on trial and switched off. What was kept is still there. The owner can switch it on again on the page "Update"`;

export function stateOf(r: Reader, id: FeatureId, bots: readonly BotRecord[]): FeatureState {
  const { name, line, until } = FEATURES[id];
  return {
    ...{ id, name, line, until, on: isOn(r, id, ALL) },
    bots: bots.map(({ slug, name }) => ({ bot: slug, name, on: isOn(r, id, slug) })),
  };
}

/** For a device of the owner, or for what a start in rescue or a way back has left to do, which has no device. */
export function turn(
  t: Tx,
  s: { id: FeatureId; bot?: string; on: boolean; deviceId?: string; now: number },
): void {
  const { id, bot = ALL, on, deviceId, now } = s;
  // A word about all of them ends what was said of single ones.
  if (bot === ALL) t.prepare('DELETE FROM feature_switches WHERE feature = ?').run([id]);
  t.prepare(
    `INSERT INTO feature_switches (feature, bot, is_on, device_id, created_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (feature, bot) DO UPDATE SET
       is_on = excluded.is_on, device_id = excluded.device_id, created_at = excluded.created_at`,
  ).run([id, bot, on ? 1 : 0, deviceId ?? null, now]);
  t.append({ type: 'features.changed', payload: { id, on, ...(bot === ALL ? {} : { bot }) } });
}
