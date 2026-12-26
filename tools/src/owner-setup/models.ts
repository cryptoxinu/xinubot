import { existsSync } from 'node:fs';
import { GitHub, type Rooms } from './github.ts';
import { KEPT_AS } from './kept.ts';
import type { Outside } from './outside.ts';

export const ROOM = 'live';
/** What the sitting puts into that room beside the keys, so its presence says that there was a sitting. */
export const SENTINEL = 'XINU_SENTINEL';
const KEY = 'xinu-live-tests';

export const MODELS = [
  { name: 'XINU_LIVE_ANTHROPIC_KEY', company: 'Anthropic', at: 'anthropic' },
  { name: 'XINU_LIVE_OPENAI_KEY', company: 'OpenAI', at: 'openai' },
] as const;
type Model = (typeof MODELS)[number];

/** What a company answers to a key: its number, or 0 when nothing came back. Asking for the models costs nothing. */
async function answerTo(o: Outside, at: Model['at'], key: string): Promise<number> {
  if (!/^[\x21-\x7e]{20,}$/.test(key)) return 401;
  const headers: Record<string, string> =
    at === 'anthropic'
      ? { 'x-api-key': key, 'anthropic-version': '2023-06-01' }
      : { authorization: `Bearer ${key}` };
  return fetch(`${o.at[at]}/v1/models`, { headers, signal: AbortSignal.timeout(30_000) }).then(
    (r) => r.status,
    () => 0,
  );
}

/** One key for the tests with real models. Undefined: the one that is there stays, where that is allowed. */
export async function modelKey(
  o: Outside,
  m: Model,
  { mayStay }: { mayStay: boolean },
): Promise<string | undefined> {
  const how = mayStay ? 'paste a new one, or only press Return to keep the old one' : 'paste';
  for (;;) {
    const key = (await o.hidden(`  ${m.company}, the key "${KEY}" (${how}; it is not shown): `)).trim();
    if (mayStay && key === '') return undefined;
    let status = await answerTo(o, m.at, key);
    while (status === 0 || status === 429 || status >= 500) {
      await o.ask(`  ${m.company} does not answer now (${status}). Press Return to try the same key again. `);
      status = await answerTo(o, m.at, key);
    }
    if (status === 200) {
      o.say(`  ${m.company}: it knows the key. Whether there is credit shows in the first test`);
      return key;
    }
    o.say(`  ${m.company} refuses this key (${status}). Once more:`);
  }
}

const read = (text: string): Rooms[string] => JSON.parse(text) as Rooms[string];

/**
 * Newer keys belong to the copy of one sitting. A stop between the two deletions leaves them without it, and the next one
 * to read them would lay ended keys over good ones. GitHub has them by then, so they go before anything is asked.
 */
export function dropLeftOver(o: Outside): void {
  if (!o.keep.has() && o.newer.has()) o.newer.drop();
}

/** Reads what is kept as the owner will need it later: with the question of macOS. Newer keys take their place in it. */
export function readKept(o: Outside): Rooms {
  o.say(
    `  macOS asks for the password of this Mac to open "${KEPT_AS}". Choose "Allow", not "Always Allow".`,
  );
  const rooms = JSON.parse(o.keep.read()) as Rooms;
  if (!o.newer.has()) return rooms;
  o.say('  It asks once more, for the model keys that came later. "Allow" again.');
  return { ...rooms, [ROOM]: { ...rooms[ROOM], ...read(o.newer.read()) } };
}

/** Puts another key of a model company in the place of one that was lost, ended or wrong. Apple has no part in it. */
export async function models(o: Outside): Promise<void> {
  const github = new GitHub(o.gh, o.repository);
  if (existsSync(o.folder)) throw new Error('The setup is not finished. Start that line first');
  o.say(`1 of 2  GitHub: locks for ${github.repository}`);
  github.lock();
  if (!github.has(ROOM, SENTINEL))
    throw new Error(
      `${github.repository} has no keys yet, so there is none to replace. The setup comes first`,
    );
  dropLeftOver(o);

  o.say('2 of 2  The keys of the two model companies');
  const fresh: Rooms[string] = {};
  for (const m of MODELS) {
    const key = await modelKey(o, m, { mayStay: true });
    if (key !== undefined) fresh[m.name] = key;
  }
  const names = Object.keys(fresh);
  // What a try before this one kept and could not hand in is handed in now.
  let all = fresh;
  if (o.newer.has()) {
    o.say('  macOS asks for the password of this Mac. Choose "Allow", not "Always Allow".');
    all = { ...read(o.newer.read()), ...fresh };
  }
  if (Object.keys(all).length === 0) {
    o.say('Done. Nothing was changed.');
    return;
  }
  // Kept first, because a company shows a key only once. Without the copy of the sitting there is nothing to complete.
  if (o.keep.has() && names.length > 0) o.newer.keep(JSON.stringify(all));
  o.say(`  ${github.fill({ [ROOM]: all })} secrets are in place`);
  for (const { company } of MODELS.filter((m) => names.includes(m.name)))
    o.say(`  At ${company}, delete the older key "${KEY}" if it is still there. Only that one.`);
  o.say('Done. Copy any word now, so that the last key leaves the clipboard.');
}
