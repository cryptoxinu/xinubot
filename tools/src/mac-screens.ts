import { execFile } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, join } from 'node:path';
import { isMain } from './lib.ts';

/**
 * Draws the pages of the Mac app for whoever looks at them. The app itself does it: a debug build that is asked for one
 * page shows it with invented talks, takes the picture of its own window and quits.
 */
export interface Look {
  page: string;
  /** The invented talks, by a name that `Demo.Scenario` knows. */
  scene: string;
  /** Where the window goes, by a name that `Desk.show` knows. */
  place?: string;
  /** What lies beside the talk or over it. */
  layer?: string;
  /** What is wrong from the start. */
  trouble?: string;
  isSmall?: boolean;
  /** Of the letters. */
  sizes?: readonly Size[];
}
type Size = 'usual' | 'largest';

const sizes: readonly Size[] = ['usual', 'largest'];
const work = 'scene.mac.work';
const trip = 'scene.mac.trip';
export const LOOKS: readonly Look[] = [
  { page: 'talk', scene: 'scene.mac.talk', place: 'bot.poppy', sizes },
  { page: 'talk-small', scene: 'scene.mac.talk', place: 'bot.poppy', isSmall: true, sizes },
  { page: 'computer', scene: work, place: 'bot.poppy', layer: 'computer', sizes },
  { page: 'computers', scene: work, place: 'computers' },
  { page: 'computer-full', scene: work, place: 'bot.poppy', layer: 'computer.full' },
  { page: 'vault', scene: work, place: 'vault', sizes },
  { page: 'vault-item', scene: work, place: 'vault', layer: 'item', sizes: ['largest'] },
  { page: 'saved', scene: 'scene.saved', place: 'bot.poppy' },
  { page: 'sign', scene: work, place: 'bot.mara', layer: 'sign', sizes },
  { page: 'sign-small', scene: work, place: 'bot.mara', layer: 'sign', isSmall: true, sizes },
  { page: 'sign-elsewhere', scene: work, place: 'bot.mara', layer: 'sign', trouble: 'other-face', sizes },
  { page: 'sign-closed-lid', scene: work, place: 'bot.mara', layer: 'sign', trouble: 'closed-lid' },
  { page: 'sign-purchase', scene: work, place: 'bot.ledger', layer: 'sign' },
  { page: 'can-do', scene: trip, place: 'can-do.atlas', sizes },
  { page: 'can-do-item', scene: trip, place: 'can-do.atlas', layer: 'item', sizes: ['largest'] },
  { page: 'comparison', scene: trip, place: 'bot.atlas', layer: 'comparison', sizes },
  { page: 'draft', scene: 'scene.mac.draft', place: 'bot.post' },
  { page: 'card', scene: 'scene.mac.draft', place: 'bot.post', layer: 'card', sizes },
  { page: 'card-small', scene: 'scene.mac.draft', place: 'bot.post', layer: 'card', isSmall: true },
  { page: 'choice', scene: 'scene.mac.choice', place: 'bot.poppy', sizes },
  { page: 'views', scene: 'cards.view', place: 'bot.poppy', sizes },
  { page: 'many', scene: 'scene.mac.many', place: 'bot.poppy', sizes },
  { page: 'inbox', scene: work, place: 'inbox', sizes },
  { page: 'rooms', scene: 'scene.house', place: 'rooms', sizes },
  { page: 'rooms-small', scene: 'scene.house', place: 'rooms', isSmall: true, sizes },
  { page: 'rooms-held', scene: 'scene.house', place: 'rooms', layer: 'held.Big lamp', sizes },
  { page: 'rooms-lock', scene: 'scene.house', place: 'rooms', layer: 'held.Front door' },
  { page: 'rooms-none', scene: 'scene.house.none', place: 'rooms' },
  { page: 'rooms-away', scene: 'scene.house.away', place: 'rooms' },
  { page: 'bot', scene: work, place: 'page.poppy', sizes },
  { page: 'new-bot', scene: work, place: 'new_bot', sizes },
  { page: 'memory', scene: work, place: 'memory', sizes },
  { page: 'bot-access', scene: work, place: 'access.poppy' },
  { page: 'settings', scene: work, place: 'you', sizes },
  { page: 'bots-mac', scene: work, place: 'mac', sizes },
  { page: 'open-disk', scene: work, place: 'mac', trouble: 'open-disk' },
  { page: 'connection', scene: work, place: 'connection' },
  { page: 'own-relay', scene: work, place: 'relay' },
  { page: 'this-mac', scene: work, place: 'device', sizes },
  { page: 'this-mac-other-fingers', scene: work, place: 'device', trouble: 'other-face', sizes },
  { page: 'this-mac-closed-lid', scene: work, place: 'device', trouble: 'closed-lid' },
  { page: 'this-mac-host-here', scene: work, place: 'device', trouble: 'host-here' },
  { page: 'this-mac-in-question', scene: work, place: 'device', trouble: 'in-question' },
  { page: 'pair-again', scene: work, place: 'device', layer: 'offer', trouble: 'other-face', sizes },
  { page: 'new-device', scene: work, place: 'device', trouble: 'new-device' },
  { page: 'set-up', scene: 'fresh', place: 'setup', sizes },
  { page: 'set-up-by-itself', scene: 'fresh' },
  { page: 'models', scene: work, place: 'models', sizes },
  { page: 'limits', scene: work, place: 'limits' },
  { page: 'access', scene: work, place: 'access' },
  { page: 'rules', scene: work, place: 'waiting' },
  { page: 'folder', scene: work, place: 'folder' },
  { page: 'connections', scene: 'scene.connections', place: 'connections', sizes },
  { page: 'update', scene: 'scene.mac.update', place: 'update', sizes },
  { page: 'update-sign', scene: 'scene.mac.update', place: 'update', layer: 'sign' },
  { page: 'update-tonight', scene: 'scene.mac.tonight', place: 'update', sizes },
  { page: 'updated', scene: 'scene.mac.updated', place: 'update', sizes },
  { page: 'update-offer', scene: 'scene.mac.updated', place: 'update_offer', sizes },
  { page: 'update-try-out', scene: 'scene.mac.tryout', place: 'update', sizes },
  { page: 'try-out', scene: 'scene.mac.tryout', layer: 'tryout', sizes },
  { page: 'update-unfinished', scene: 'scene.mac.unfinished', place: 'update' },
  { page: 'put-back', scene: 'scene.back' },
  { page: 'unpaired', scene: 'unpaired', sizes },
  { page: 'offer', scene: 'unpaired', layer: 'offer', sizes },
  { page: 'offer-host-here', scene: 'unpaired', layer: 'offer', trouble: 'host-here', sizes },
  { page: 'digits-here', scene: 'unpaired', layer: 'digits-here', trouble: 'host-here', sizes },
  { page: 'empty', scene: 'empty', sizes },
];

interface Shot {
  /** Below the folder of the pictures: the page, and in it the size of the letters and the mode. */
  file: string;
  args: string[];
  env: Record<string, string>;
}

/** What the app is asked for each picture. The names of the variables are those of `DemoStart` and `WindowPicture`. */
export function shots(looks: readonly Look[] = LOOKS): Shot[] {
  return looks.flatMap((look) =>
    (look.sizes ?? ['usual']).flatMap((size) =>
      ['light', 'dark'].map((mode) => ({
        file: `XinuMac/${look.page}/mac-${size}-${mode}.png`,
        args: [
          ...['-textSize', size === 'largest' ? '2' : '1'],
          ...['-AppleShowScrollBars', 'WhenScrolling'],
          ...['-AppleLocale', 'en_GB', '-AppleICUForce24HourTime', 'YES'],
        ],
        env: {
          XINU_DEMO: look.scene,
          XINU_SIZE: look.isSmall === true ? '900x600' : '1280x800',
          XINU_DARK: mode === 'dark' ? '1' : '0',
          // Until everything has come in and stands still.
          XINU_WAIT: '3500',
          ...(look.place === undefined ? {} : { XINU_PLACE: look.place }),
          ...(look.layer === undefined ? {} : { XINU_LAYER: look.layer }),
          ...(look.trouble === undefined ? {} : { XINU_TROUBLE: look.trouble }),
        },
      })),
    ),
  );
}

const TRIES = 2;
const LIMIT_MS = 60_000;

/** Draws them, some at a time, and gives the files that did not come. */
export async function draw(
  app: string,
  out: string,
  wanted: readonly Shot[],
  atOnce = Math.min(3, availableParallelism()),
): Promise<string[]> {
  const waiting = [...wanted];
  const missing: string[] = [];
  const one = async ({ file, args, env }: Shot): Promise<void> => {
    const place = join(out, file);
    mkdirSync(dirname(place), { recursive: true });
    for (let n = 0; n < TRIES && !existsSync(place); n += 1)
      await new Promise<void>((done) => {
        const options = { env: { ...process.env, ...env, XINU_PICTURE: place }, timeout: LIMIT_MS };
        // How it ended says less than whether the picture is there.
        execFile(app, args, options, () => {
          done();
        });
      });
    if (!existsSync(place)) missing.push(file);
  };
  const worker = async (): Promise<void> => {
    for (let next = waiting.shift(); next !== undefined; next = waiting.shift()) await one(next);
  };
  await Promise.all(Array.from({ length: atOnce }, worker));
  return missing.sort((a, b) => (a < b ? -1 : 1));
}

if (isMain(import.meta.url)) {
  const [app, out] = process.argv.slice(2);
  if (app === undefined || out === undefined)
    throw new Error('mac-screens <the program in the app> <folder>');
  const all = shots();
  const missing = await draw(app, out, all);
  console.log(`${String(all.length - missing.length)} of ${String(all.length)} pictures`);
  for (const file of missing) console.log(`::error::the app drew no ${file}`);
  if (missing.length > 0) process.exitCode = 1;
}
