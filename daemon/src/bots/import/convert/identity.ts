import type { BotRecipe } from '@xinu/proto';
import { XinuError } from '../../../errors.ts';
import { MAX_NAME, isLine, readBot } from '../../bot-file.ts';
import { slug } from '../../../memory/predicates.ts';
import { fitting } from './memory.ts';

/** The most that `SOUL.md` holds (contracts, section 10), and a line that names the note beside it. */
const SOUL = 2000;
export const REST = 'imported-instructions';

export interface OldTexts {
  /** The name of its folder. */
  folder: string;
  identity: readonly string[];
  instructions: readonly string[];
  /** Of a bot that was made here once. */
  botFile?: string;
}
/** Folders whose name says nothing of who lives in them. */
const NO_NAME = /^(?:workspace|bot|bots|agent|assistant|main|default|data|home|config|export|backup)?$/i;
const NAME = /^\s*(?:[-*]\s*)?(?:\*\*|__)?name(?:\*\*|__)?\s*:\s*(?:\*\*|__)?\s*(\S.*?)\s*$/im;

/** A slug for a folder, with nothing left of its dots and blanks. */
export const slugOf = (name: string): string =>
  slug(name)
    .replaceAll('_', '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-+/g, '-')
    .slice(0, 48)
    .replace(/^-|-$/g, '');

const titled = (folder: string): string =>
  folder
    .replace(/^\.+|^workspace[-_]+/i, '')
    .replace(/[-_]+/g, ' ')
    .trim()
    .replace(/^\p{L}/u, (l) => l.toUpperCase());

/** How it was called: in its own words, else after its folder. */
function nameOf({ folder, identity }: OldTexts): string {
  for (const text of identity) {
    const said = (NAME.exec(text)?.[1] ?? '').replace(/[*_`]+/g, '').trim();
    if (isLine(said, MAX_NAME) && !/^[[(<{]/.test(said)) return said;
  }
  const named = titled(folder);
  return NO_NAME.test(named) || !isLine(named, MAX_NAME) ? 'Old assistant' : named;
}

/**
 * Who an old bot was, as a recipe of this program: its name and its words. What it was allowed to do, its models and its
 * accounts do not come along.
 */
export function profileOf(old: OldTexts): {
  profile: BotRecipe['profile'];
  slug: string;
  /** What did not fit, for a note beside it. */
  rest: string;
  notes: string[];
} {
  const notes: string[] = [];
  let own: ReturnType<typeof readBot>['file'] | null = null;
  if (old.botFile !== undefined)
    try {
      own = readBot(old.botFile).file;
    } catch (e) {
      if (!(e instanceof XinuError)) throw e;
      notes.push('its BOT.yaml cannot be read, so only its words count');
    }
  const clean = (text: string): string =>
    text
      .replace(/^\uFEFF/, '')
      .replace(/\r\n?/g, '\n')
      .trim();
  const whole = [...old.identity, ...old.instructions].map(clean).filter((t) => t !== '');
  const { fits, rest } = fitting(whole.join('\n\n'), SOUL);
  if (rest !== '')
    notes.push(`${[...rest].length} characters did not fit into SOUL.md and stand in a note of the bot`);
  const name = own?.name ?? nameOf(old);
  const role = own?.role ?? '';
  const look = own?.look;
  return {
    profile: {
      ...{ name, soul: fits },
      ...(role === '' ? {} : { role }),
      ...(look === undefined ? {} : { look: look as NonNullable<BotRecipe['profile']['look']> }),
    },
    slug: slugOf(NO_NAME.test(titled(old.folder)) ? name : titled(old.folder)) || 'old-assistant',
    ...{ rest, notes },
  };
}
