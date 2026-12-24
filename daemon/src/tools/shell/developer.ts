import { lstatSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** Where git, Python and the compilers of Apple are, the smaller installation first. */
export const PLACES = ['/Library/Developer/CommandLineTools', '/Applications/Xcode.app/Contents/Developer'];
/** The group of the administrators, who may change `/Applications` (SEC-017). */
const ADMIN = 80;

/** Whether nobody but root, or an administrator, could have put this here: neither it nor a folder above it. */
export function onlyRootWrites(path: string): boolean {
  for (let at = path; ; at = dirname(at)) {
    const s = lstatSync(at, { throwIfNoEntry: false });
    if (s === undefined || s.uid !== 0) return false;
    if ((s.mode & 0o002) !== 0 || ((s.mode & 0o020) !== 0 && s.gid !== 0 && s.gid !== ADMIN)) return false;
    if (at === dirname(at)) return true;
  }
}

/** The folder of the developer tools, or null when there is none that can be trusted. */
export function developerTools(places: readonly string[] = PLACES): string | null {
  return (
    places.find((place) => {
      try {
        return realpathSync.native(place) === place && onlyRootWrites(join(place, 'usr/bin/git'));
      } catch {
        return false;
      }
    }) ?? null
  );
}

/** What a script can be written in besides bash, for the model. Python comes with the tools of Apple; the rest is there. */
export const interpreters = (developer: string | null): string =>
  ['node', ...(developer === null ? [] : ['python3']), 'perl'].join(', ');

/** The whole environment of a job (rule 22). Nothing of the daemon's own is in it. */
export function jobEnvironment(home: string, developer: string | null): Record<string, string> {
  const folders = ['/usr/bin', '/bin', '/usr/sbin', '/sbin'];
  return {
    PATH: [...(developer === null ? [] : [join(developer, 'usr/bin')]), ...folders].join(':'),
    ...(developer === null ? {} : { DEVELOPER_DIR: developer }),
    ...{ HOME: home, TMPDIR: home, LANG: 'en_US.UTF-8', TERM: 'dumb', PAGER: 'cat' },
    ...{ GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ATTR_NOSYSTEM: '1' },
    ...{ GIT_PAGER: 'cat', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
    // Its upkeep would go on in the background after the command.
    ...{ GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'maintenance.auto', GIT_CONFIG_VALUE_0: 'false' },
    PYTHONDONTWRITEBYTECODE: '1',
  };
}
