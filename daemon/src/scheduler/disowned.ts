import { named } from '../gateway/card-lines.ts';
import type { Disowned } from '../gateway/ports.ts';
import type { Tx } from '../store/index.ts';
import type { Holds } from './holds.ts';
import { stopAtWork } from './left-behind.ts';
import { type Stored, audienceOf, automationsWhere, findAutomation } from './rows.ts';

/**
 * Takes back what devices that were never the owner's had to do with work that begins by itself. Whatever they made or
 * changed in a file is held already, and what they only switched on with their signature is held here. What of it is at
 * work stops, and what they paused or switched off is named. Every device reads that, so private work has no name there.
 */
export function takeBackAutomations(
  t: Tx,
  { holds, cancel }: { holds: Holds; cancel: (runId: string, by: string) => void },
  { devices, deeds, by }: Disowned,
): string[] {
  const isHeld = (s: Stored): boolean => s.holds.some((h) => h.cause === 'device');
  const signed = automationsWhere(
    t,
    `json_extract(authority, '$.keyId') IN (SELECT key_id FROM approval_keys
       WHERE device_id IN (SELECT value FROM json_each(?)))`,
    [JSON.stringify(devices)],
  ).filter((s) => !isHeld(s));
  for (const s of signed) holds.add(t, s, 'device');

  stopAtWork(t, automationsWhere(t, "enabled = 1 AND holds <> '[]'").filter(isHeld), cancel, by);

  const touched = new Set(
    deeds.flatMap(({ route, what }) =>
      route === 'POST /automations/{bot}/{slug}/state' || route === 'POST /reminders/{bot}/{slug}/state'
        ? [what]
        : [],
    ),
  );
  const off = [...touched].flatMap((what) => {
    const [bot = '', slug = ''] = what.split('/');
    const s = findAutomation(t, { bot, slug });
    if (s === null || isHeld(s)) return [];
    return !s.enabled || s.holds.some((h) => h.cause === 'owner') ? [s] : [];
  });
  const names = (all: readonly Stored[]): string => {
    const shared = all.filter((s) => audienceOf(t, s) === 'space');
    const some = shared.map((s) => `“${holds.nameOf(t, s) ?? s.slug}” of ${s.bot}`);
    return named(
      shared.length === all.length ? some : [...some, 'work of a talk that is only on one device'],
    );
  };
  return [
    ...(signed.length === 0 ? [] : [`Paused, for it had switched them on: ${names(signed)}.`]),
    ...(off.length === 0
      ? []
      : [`It paused these, or put them away: ${names(off)}. Start them again if you want them.`]),
  ];
}
