/** A process that a test kills while it changes `home/`. It does its work once and ends; what it knew goes to stdout. */
import { join } from 'node:path';
import { systemClock } from '../../src/clock.ts';
import { Home } from '../../src/bots/home-repo.ts';
import { idMaker } from '../../src/ids.ts';
import { createLogger } from '../../src/log.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import { openDataDir } from '../../src/store/datadir.ts';
import { openStore } from '../../src/store/index.ts';
import { OWNER } from './home-start.ts';

const [root = '', what = ''] = process.argv.slice(2);
const dir = openDataDir(root);
const redactor = new PatternRedactor();
const log = createLogger({ write: () => undefined, clock: systemClock, redactor });
const store = openStore({ dir, clock: systemClock, redactor, log });
const home = new Home({
  ...{ store: () => store, clock: systemClock, newId: idMaker(systemClock) },
  ...{ root: join(dir.root, 'home'), room: () => true },
});
const files = (n: string): { path: string; text: string | null }[] => [
  { path: 'bots/ada/SOUL.md', text: `soul ${n} pomegranate\n` },
  { path: 'bots/ada/notes/one.md', text: n === 'new' ? null : `note ${n}\n` },
  { path: 'bots/ada/notes/two.md', text: n === 'new' ? `two ${n}\n` : null },
];
const change = { verb: 'edit', actor: OWNER, origin: 'owner' } as const;
if (what === 'first') await home.commit({ ...change, files: files('old').slice(0, 2) });
if (what === 'commit') await home.commit({ ...change, files: files('new') });
if (what === 'rewrite') await home.rebuildHistory((_, __, text) => text.replaceAll('pomegranate', 'fruit'));
store.close();
