import { hostOf } from '../web/egress/addresses.ts';
import { XinuError } from '../errors.ts';

/** Where a repository of these places comes from when it is fetched as one archive. */
const ARCHIVES: Readonly<Record<string, (path: string) => string>> = {
  'github.com': (path) => `https://codeload.github.com/${path}/tar.gz/HEAD`,
  'gitlab.com': (path) => `https://gitlab.com/${path}/-/archive/HEAD/source.tar.gz`,
  'codeberg.org': (path) => `https://codeberg.org/${path}/archive/HEAD.tar.gz`,
};
/** What else such a place answers from. */
const BESIDE: Readonly<Record<string, readonly string[]>> = {
  'github.com': [
    ...[
      'codeload.github.com',
      'api.github.com',
      'raw.githubusercontent.com',
      'objects.githubusercontent.com',
    ],
    'release-assets.githubusercontent.com',
  ],
};
/**
 * Where the usual programs to build and to install come from. A project that has a network at all has these: nothing of the
 * owner's is in it that they did not give, and what is installed stays in that folder of the bot's own Mac (R-682).
 */
export const USUAL_HOSTS: readonly string[] = [
  ...['registry.npmjs.org', 'registry.yarnpkg.com', 'nodejs.org', 'pypi.org', 'files.pythonhosted.org'],
  ...[
    'astral.sh',
    'releases.astral.sh',
    'crates.io',
    'index.crates.io',
    'static.crates.io',
    'static.rust-lang.org',
  ],
  ...['proxy.golang.org', 'sum.golang.org', 'go.dev', 'dl.google.com', 'rubygems.org', 'index.rubygems.org'],
  ...['github.com', ...(BESIDE['github.com'] ?? [])],
];
/** What the vendor's own program talks to. */
export const AGENT_HOSTS = {
  codex: ['chatgpt.com', 'auth.openai.com', 'api.openai.com'],
  // As its maker lists them. The way to the owner's mail and files that are connected there is none of them.
  claude: ['api.anthropic.com', 'claude.ai', 'claude.com', 'platform.claude.com'],
} as const;

export interface Repository {
  /** Without a name, a password or a mark in it. */
  url: string;
  hosts: string[];
  /** Null: this place gives no archive that we know of, so only git can fetch it. */
  archive: string | null;
}

const wrong = (field: string, why: string): never => {
  throw new XinuError('invalid_argument', `${field} ${why}`, { field });
};

/** `owner/name` is one of GitHub. Everything else is a whole https address. */
export function repositoryOf(given: string): Repository {
  const text = /^[\w.-]+\/[\w.-]+\/*$/.test(given) ? `https://github.com/${given}` : given;
  const url = URL.canParse(text) ? new URL(text) : wrong('repository', 'is no address: use https://…');
  if (url.protocol !== 'https:' || url.port !== '') wrong('repository', 'is fetched by https alone');
  if (url.username !== '' || url.password !== '')
    wrong('repository', 'holds no name and no password. A private one is not fetched yet');
  const path = url.pathname.replace(/^\/+|\/+$/g, '').replace(/\.git$/, '');
  if (!/^[\w.~-]+(?:\/[\w.~-]+)+$/.test(path) || path.split('/').some((p) => p === '..' || p === '.'))
    wrong('repository', 'names no repository: use https://host/owner/name');
  const host = exact(url.hostname);
  return {
    url: `https://${host}/${path}`,
    hosts: [host, ...(BESIDE[host] ?? [])],
    archive: ARCHIVES[host]?.(path) ?? null,
  };
}

/** Names alone, each as it is: no address in numbers, no star and nothing of this network. */
export function exact(given: string): string {
  const host = hostOf(given);
  if (host === null || !/^(?=.{4,253}$)(?:[a-z0-9-]{1,63}\.)+[a-z][a-z0-9-]*$/.test(host))
    return wrong('hosts', 'are names such as example.com');
  return host;
}

/**
 * Brings the source into `code`. The two addresses are arguments and never a part of these words. macOS has no git before
 * the tools of Apple are there, so the archive comes then.
 */
export const FETCH = `set -eu -o pipefail
if xcode-select -p >/dev/null 2>&1; then
  git -c core.hooksPath=/dev/null clone --depth 50 -- "$1" code
elif [ -n "$2" ]; then
  mkdir code
  curl --fail --silent --show-error --location -- "$2" | tar -xz --strip-components 1 -C code
else
  echo "git is not in this Mac, and this place gives no archive that is known" >&2
  exit 69
fi
ls -la code`;
