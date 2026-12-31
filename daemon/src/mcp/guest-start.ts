import { USUAL_HOSTS } from '../desk/work-hosts.ts';
import type { LocalServer } from './config.ts';

/** What stands for the folders of a plug-in in its set-up, by the names that its maker writes. It is put in over there. */
export const PLACES_THERE: Readonly<Record<string, string>> = {
  CLAUDE_PLUGIN_ROOT: '${CLAUDE_PLUGIN_ROOT}',
  CLAUDE_PLUGIN_DATA: '${CLAUDE_PLUGIN_DATA}',
};

/** Fetched there from its maker, and held against its digest before it runs. Both are free software, and none is in our app. */
const NPM = {
  version: '11.21.3',
  // As the registry has it, in the writing of `shasum`.
  sha512: Buffer.from(
    '5Cf+jE+XctbhH/zjOOqXC+ity7eec/Tkk4Ql38tf6w+1htp2wYPHmE4c1R1Es3DY227Ac14+SLrlYJwkBicbTg==',
    'base64',
  ).toString('hex'),
};
const UV = {
  version: '0.13.15',
  sha256: 'fd5de59c5e2bb987ee79ecfc4176973a0ad0befa8a8833e2dbf09a17678a6c21',
};

type Way = 'node' | 'npm' | 'npx' | 'uv' | 'uvx' | 'python' | 'shell' | 'own';
const WAYS: Readonly<Record<string, Way>> = {
  ...{ node: 'node', npm: 'npm', npx: 'npx', uv: 'uv', uvx: 'uvx' },
  ...{ python: 'python', python3: 'python', sh: 'shell', bash: 'shell', zsh: 'shell' },
};
const CONTAINERS = ['docker', 'podman', 'nerdctl', 'container'];
/** The last part of a program that is named by a path of the system. */
const SYSTEM = /^\/(?:usr\/(?:local\/)?|opt\/homebrew\/)?bin\//;
const nameOf = (command: string): string => command.replace(SYSTEM, '').toLowerCase();
const isInside = (command: string): boolean =>
  !command.split('/').includes('..') &&
  (/^\$\{CLAUDE_PLUGIN_ROOT\}\/./.test(command) || /^[^/$].*\/./.test(command));

/** How this program starts in the bot's own Mac. Null: not at all. */
const wayOf = (command: string): Way | null =>
  Object.hasOwn(WAYS, nameOf(command)) ? (WAYS[nameOf(command)] ?? null) : isInside(command) ? 'own' : null;

/** Why this program cannot run in the bot's own Mac, or null. */
export function whyNotThere(command: string): string | null {
  if (wayOf(command) !== null) return null;
  const name = nameOf(command);
  return CONTAINERS.includes(name)
    ? `it wants to run in ${name}, and the bot's own Mac has no containers`
    : "it needs a program that is neither in the plug-in nor in the bot's own Mac: " +
        JSON.stringify(command.slice(0, 80));
}
/** Whether it may have to fetch packages at its start, or a language to run in. */
export const fetches = ({ command }: Pick<LocalServer, 'command'>): boolean =>
  !['node', 'own'].includes(wayOf(command) ?? '');
/** Where it may go: what the owner signed, and the usual sources of packages for one that is fetched at its start. */
export const hostsThere = (d: Pick<LocalServer, 'command' | 'networkHosts'>): string[] =>
  fetches(d) ? [...new Set([...d.networkHosts, ...USUAL_HOSTS])] : d.networkHosts;
/** Whether the program that runs this daemon has to be laid there first. */
export const needsNode = ({ command }: Pick<LocalServer, 'command'>): boolean => {
  const way = wayOf(command);
  // A file of its own can be a script of Node as well.
  return way !== 'uv' && way !== 'uvx' && way !== 'python';
};

/** The file with the plug-in, as it lies in `in` over there. */
export const PARCEL = 'plug-in.tar';
/** As many words may follow its program, since the helper takes only so many for a whole command. */
export const MOST_ARGS = 50;
/**
 * Runs there in the folder of this server, before its own program. First it lays the files out anew, so that nothing of an
 * earlier start stays among them. Then it reads its surroundings line by line from its input, each value in base64, up to an
 * empty line: so no secret is in an argument, a file or a log. What it writes beside its answers is read by nobody.
 */
const START = `set -eu -o pipefail
exec 2>/dev/null
way=$1 npm=$2 npm_sum=$3 uv=$4 uv_sum=$5 command=$6
shift 6
here=$PWD root=$PWD/server data=$HOME/data
rm -rf server && mkdir -p server "$data" "$HOME/.local/bin"
tar -xf "in/${PARCEL}" -C server
chmod -R u+x server
at_root='\${CLAUDE_PLUGIN_ROOT}' at_data='\${CLAUDE_PLUGIN_DATA}'
put() { said=$1; said=\${said//"$at_root"/$root}; said=\${said//"$at_data"/$data}; }
while IFS= read -r line && [ -n "$line" ]; do
  value=$(printf %s "\${line#*=}" | base64 --decode; printf .)
  put "\${value%.}"
  export "\${line%%=*}=$said"
done
export CLAUDE_PLUGIN_ROOT=$root CLAUDE_PLUGIN_DATA=$data
all=()
for one in "$@"; do put "$one"; all+=("$said"); done
put "$command"; command=$said
fetch() { curl --fail --silent --location --retry 2 --output "$2" -- "$1"; }
get_npm() {
  npm_at=$HOME/xinu-tools/npm-$npm
  [ -f "$npm_at/bin/npx-cli.js" ] && return
  rm -rf "$npm_at" && mkdir -p "$npm_at"
  fetch "https://registry.npmjs.org/npm/-/npm-$npm.tgz" "$here/tmp/npm.tgz"
  echo "$npm_sum  $here/tmp/npm.tgz" | shasum -a 512 -c - >/dev/null
  tar -xzf "$here/tmp/npm.tgz" -C "$npm_at" --strip-components 1
}
get_uv() {
  uv_at=$HOME/xinu-tools/uv-$uv
  [ -x "$uv_at/uv" ] && return
  rm -rf "$uv_at" && mkdir -p "$uv_at"
  fetch "https://github.com/astral-sh/uv/releases/download/$uv/uv-aarch64-apple-darwin.tar.gz" "$here/tmp/uv.tgz"
  echo "$uv_sum  $here/tmp/uv.tgz" | shasum -a 256 -c - >/dev/null
  tar -xzf "$here/tmp/uv.tgz" -C "$uv_at" --strip-components 1
}
cd "$root"
case $way in
  node) exec node \${all[@]+"\${all[@]}"} ;;
  npm) get_npm; exec node "$npm_at/bin/npm-cli.js" \${all[@]+"\${all[@]}"} ;;
  npx) get_npm; exec node "$npm_at/bin/npx-cli.js" --yes \${all[@]+"\${all[@]}"} ;;
  uv) get_uv; PATH=$uv_at:$PATH; exec uv \${all[@]+"\${all[@]}"} ;;
  uvx) get_uv; PATH=$uv_at:$PATH; exec uv tool run \${all[@]+"\${all[@]}"} ;;
  python) get_uv; PATH=$uv_at:$PATH; exec uv run --no-project python \${all[@]+"\${all[@]}"} ;;
  shell) exec /bin/bash \${all[@]+"\${all[@]}"} ;;
  *) case $command in /*) ;; *) command=$root/$command ;; esac; exec "$command" \${all[@]+"\${all[@]}"} ;;
esac`;

/** The program and its words, without any secret. */
export function startThere({ command, args }: Pick<LocalServer, 'command' | 'args'>): string[] {
  const way = wayOf(command) ?? 'own';
  const pins = [NPM.version, NPM.sha512, UV.version, UV.sha256];
  return ['/bin/bash', '--noprofile', '--norc', '-c', START, 'server', way, ...pins, command, ...args];
}
/** What it reads first: its surroundings, and an empty line after them. */
export function surroundings(all: Readonly<Record<string, string>>): string {
  const lines = Object.entries(all).map(
    ([name, value]) => `${name}=${Buffer.from(value).toString('base64')}`,
  );
  return `${lines.join('\n')}${lines.length === 0 ? '' : '\n'}\n`;
}
