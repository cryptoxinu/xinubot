/** Names in the environment that would change what a program loads, trusts or where it connects (rule 6). In any case. */
const NAMES = new Set([
  ...['PATH', 'HOME', 'SHELL', 'TMPDIR', 'NODE_OPTIONS', 'NODE_PATH', 'NODE_EXTRA_CA_CERTS'],
  ...['NODE_TLS_REJECT_UNAUTHORIZED', 'PYTHONPATH', 'PYTHONHOME', 'PYTHONSTARTUP', 'RUBYOPT', 'PERL5OPT'],
  ...['JAVA_TOOL_OPTIONS', 'BASH_ENV', 'ENV', 'REQUESTS_CA_BUNDLE', 'CURL_CA_BUNDLE', 'GIT_SSH_COMMAND'],
]);
const FAMILIES = [/^SSL_CERT_/, /_PROXY$/, /^DYLD_/, /^LD_/, /^NPM_CONFIG_/, /^PIP_/, /^UV_/];
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

export const isEnvName = (name: string): boolean => ENV_NAME.test(name);
export function isRefusedEnv(name: string): boolean {
  const upper = name.toUpperCase();
  return NAMES.has(upper) || FAMILIES.some((f) => f.test(upper));
}

/** In the bot's own Mac nothing is there that a program could load or trust by mistake. These are what we set there. */
const OURS_THERE = new Set(['PATH', 'HOME', 'SHELL', 'TMPDIR', 'USER', 'LOGNAME']);
export function isRefusedThere(name: string): boolean {
  const upper = name.toUpperCase();
  return OURS_THERE.has(upper) || upper.endsWith('_PROXY');
}

/** Headers that belong to the connection, and those that the protocol itself sets. */
const HEADERS = new Set([
  ...['host', 'cookie', 'content-length', 'transfer-encoding', 'connection', 'upgrade', 'te', 'trailer'],
  ...['accept', 'accept-encoding', 'content-type', 'last-event-id'],
]);
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,128}$/;

export const isHeaderName = (name: string): boolean => HEADER_NAME.test(name);
export function isRefusedHeader(name: string): boolean {
  const lower = name.toLowerCase();
  return HEADERS.has(lower) || lower.startsWith('proxy-') || lower.startsWith('mcp-');
}

/** Programs that would run something else than the bytes that were approved: shells, and those that download at the start. */
const SHELLS = ['sh', 'bash', 'zsh', 'fish', 'dash', 'ksh', 'csh', 'tcsh', 'env', 'osascript'];
const DOWNLOADERS = ['npx', 'npm', 'pnpm', 'yarn', 'bunx', 'bun', 'uvx', 'uv', 'pipx', 'pip', 'pip3', 'deno'];
const CONTAINERS = ['docker', 'podman', 'nerdctl'];
const REFUSED = new Set([...SHELLS, ...DOWNLOADERS, ...CONTAINERS]);
export const isRefusedProgram = (command: string): boolean =>
  REFUSED.has((command.split(/[/\\]/).at(-1) ?? '').toLowerCase().replace(/\.(?:exe|cmd|bat)$/, ''));

/** What a name says of its value: this one is asked for in the secure form and stands in no config. */
export const isSecretName = (name: string): boolean =>
  /key|token|secret|password|passwd|credential|authorization/i.test(name);

/**
 * A long piece that nobody would think of: at least sixteen letters and digits together, a few of them digits. It may be
 * the number of an account and no key at all. Then the owner types it once more, and nothing else is lost.
 */
export const looksLikeKey = (value: string): boolean =>
  value.split(/[^\w-]+/).some((piece) => {
    const plain = piece.replaceAll(/[_-]/g, '');
    return plain.length >= 16 && plain.replaceAll(/\D/g, '').length >= 3;
  });
