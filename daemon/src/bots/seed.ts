import type { Reader } from '../engine/rows.ts';
import { FIRST_BOT } from '../policy/settings.ts';
import type { Tx } from '../store/index.ts';
import { withRights } from './bot-file.ts';
import type { Home, HomeFile } from './home-repo.ts';
import { SPACES, SPACE_NAMES } from './names.ts';
import { folderOf } from './recipe.ts';
import { rightsOf } from './rights.ts';
import { providersOf, writeAccounts, writeProviders } from './space-files.ts';
import { recordGiven } from './shipped.ts';
import { starter } from './starters.ts';

const FIRST_STARTER = 'chief-of-staff';

/** The first commit: both spaces, the empty files of the owner, and one bot for everything (rule 1). */
export function seed(t: Tx, home: Home, version: string): void {
  if (home.view(t) !== null) return;
  const files = filesOfSeed(t, home);
  const made = home.commitIn(t, {
    ...{ verb: 'create', files, origin: 'system' },
    actor: { kind: 'system', job: 'seed' },
  });
  recordGiven(t, { bot: FIRST_BOT, starter: { slug: FIRST_STARTER, version }, files, made });
}

function filesOfSeed(r: Reader, home: Home): HomeFile[] {
  const { bot } = folderOf(starter(FIRST_STARTER), {
    ...{ slug: FIRST_BOT, spaces: [...SPACES] },
    check: (path, text) => home.check(path, text),
  });
  const rights = rightsOf(r, FIRST_BOT);
  return [
    { path: 'owner/PROFILE.md', text: '' },
    { path: 'owner/STANDING.md', text: '' },
    ...SPACES.flatMap((space) => [
      { path: `spaces/${space}/SPACE.md`, text: `# ${SPACE_NAMES[space]}\n` },
      { path: `spaces/${space}/accounts.yaml`, text: writeAccounts(r, space) },
      { path: `spaces/${space}/providers.yaml`, text: writeProviders(providersOf(r, space)) },
    ]),
    ...bot.files.map((f) =>
      f.path === `bots/${FIRST_BOT}/BOT.yaml` && f.text !== null
        ? { ...f, text: withRights(f.text, { rights, archived: false }) }
        : f,
    ),
  ];
}
