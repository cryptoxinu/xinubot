import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { Pins } from '../../src/runtime/claude-plan/install.ts';
import { fakeRegistry, member, sha512, tgz } from './npm-tarball.ts';

/** What the page of the company would show, for the owner of the test. */
export const GOOD_CODE = 'right-code-of-the-test#state-of-the-test';
/** Of the right form, and the company does not know it: the program ends. */
export const DEAD_CODE = 'spent-code-of-the-test#state-of-the-test';
/** The program does not take it, and asks once more. */
export const ODD_CODE = 'other-code-of-the-test#state-of-the-test';
export const PAGE = 'https://claude.ai/oauth/authorize?code=true&state=of-the-test';
export const OWNER = 'owner@example.test';

/**
 * The vendor's program as far as signing in goes. It says and does what the pinned one did when it was run on a machine
 * of GitHub without an account: the page on stdout, a code that is not whole refused on stderr while it goes on waiting,
 * and a closed stdin that does not end it. What it does with a code of the right form is assumed. Beside the folders of
 * the sign-ins it writes down what it was asked, and with which environment. With `stuck.txt` there it cannot sign out,
 * and with `nameless.txt` it does not say who is signed in.
 */
const PROGRAM = `#!/bin/sh
who="$CLAUDE_CONFIG_DIR/who"
beside="$CLAUDE_CONFIG_DIR/.."
echo "$* $(basename "$CLAUDE_CONFIG_DIR")" >> "$beside/asked.txt"
env >> "$beside/env.txt"
case "$1 $2" in
  "auth status")
    if [ -f "$who" ] && [ -f "$beside/nameless.txt" ]; then
      echo '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty"}'
      exit 0
    fi
    if [ -f "$who" ]; then
      printf '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","email":"%s"}\\n' "$(cat "$who")"
      exit 0
    fi
    echo '{"loggedIn":false,"authMethod":"none","apiProvider":"firstParty"}'
    exit 1 ;;
  "auth login")
    page="${PAGE}"
    [ -f "$beside/page.txt" ] && page="$(cat "$beside/page.txt")"
    printf "Opening browser to sign in\\nIf the browser didn't open, visit:\\n%s\\nPaste code here if prompted > " "$page"
    while read -r code; do
      case "$code" in
        right-*) echo "${OWNER}" > "$who"; echo "Login successful."; exit 0 ;;
        spent-*) echo "Login failed: the code is not valid" >&2; exit 1 ;;
        *) echo "That doesn't look like the full code." >&2 ;;
      esac
    done
    exec sleep 600 ;;
  "auth logout")
    [ -f "$beside/stuck.txt" ] && exit 1
    rm -f "$who"
    echo "Successfully logged out"
    exit 0 ;;
esac
exit 2
`;

/** The program as a file, for a daemon that is told where it is. */
export function claudeProgram(folder: string): string {
  const file = join(folder, 'claude');
  writeFileSync(file, PROGRAM);
  chmodSync(file, 0o755);
  return file;
}
/** What it was asked so far, each with the name of the folder of its sign-in. */
export const askedOf = (loginRoot: string): string[] => linesOf(join(loginRoot, 'asked.txt'));
export const envOf = (loginRoot: string): string[] => linesOf(join(loginRoot, 'env.txt'));
const linesOf = (file: string): string[] =>
  existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : [];

/** For a daemon whose program is pinned for this platform alone. */
export const PLATFORM = 'test-plat';
export const fromRegistry = async (url: string): Promise<Uint8Array> => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`registry ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
};

/**
 * A pretended registry with three packages that are just enough for the lane to load from the installed folder: an SDK
 * that exports the names the adapter imports, a `zod` beside it, and the platform package with the program.
 */
export async function pinnedClaude(t: TestContext): Promise<Pins> {
  const sdk = tgz([
    member('package.json', '{"name":"@acme/sdk","main":"sdk.mjs","type":"module"}'),
    member(
      'sdk.mjs',
      'export function query(){}; export function tool(){}; export function createSdkMcpServer(){};',
    ),
  ]);
  const zod = tgz([
    member('package.json', '{"name":"zod","main":"index.mjs","type":"module"}'),
    member('index.mjs', 'export const z = { string: () => ({}) };'),
  ]);
  const program = tgz([
    member('package.json', '{"name":"@acme/sdk-test-plat"}'),
    { ...member('claude', PROGRAM), mode: 0o755 },
  ]);
  const base = await fakeRegistry(t, { '/sdk.tgz': sdk, '/zod.tgz': zod, '/program.tgz': program });
  const version = '1.0.0';
  const pin = (name: string, file: string, bytes: Uint8Array) => ({
    ...{ name, version, tarball: `${base}/${file}.tgz`, integrity: sha512(bytes) },
  });
  return {
    ...{ runtime: 'claude', package: '@acme/sdk', version, programVersion: '2.1.0' },
    ...{ main: 'sdk.mjs', registry: `${base}/` },
    packages: [
      pin('@acme/sdk', 'sdk', sdk),
      pin('zod', 'zod', zod),
      { ...pin('@acme/sdk-test-plat', 'program', program), platform: PLATFORM },
    ],
  };
}
