import { isMain } from './lib.ts';

type Env = Readonly<Record<string, string | undefined>>;

/** In a job that may use secrets: the synthetic secret is there and well formed. */
export function sentinelPresent(env: Env): boolean {
  return /^[0-9a-f]{64}$/.test(env['XINU_SENTINEL'] ?? '');
}

/** In every other job: the secret is absent. */
export function sentinelAbsent(env: Env): boolean {
  return (env['XINU_SENTINEL'] ?? '') === '';
}

/** The token is read-only when GitHub refuses, with 403, to create a ref that could never exist anyway. */
export async function tokenIsReadOnly(env: Env): Promise<boolean> {
  const { GITHUB_API_URL: api, GITHUB_REPOSITORY: repository, GITHUB_TOKEN: token } = env;
  if (!api || !repository || !token) return false;
  const answer = await fetch(`${api}/repos/${repository}/git/refs`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' },
    body: JSON.stringify({ ref: 'refs/heads/guard-probe', sha: '0'.repeat(40) }),
    signal: AbortSignal.timeout(30_000),
  });
  await answer.body?.cancel();
  // A used-up limit is answered with 403 too, and says nothing about the token.
  const limited = answer.headers.get('x-ratelimit-remaining') === '0' || answer.headers.has('retry-after');
  return answer.status === 403 && !limited;
}

if (isMain(import.meta.url)) {
  const say = (name: string, ok: boolean): void => {
    console.log(`${name}: ${ok ? 'pass' : 'FAIL'}`);
    if (!ok) process.exitCode = 1;
  };
  if (process.argv[2] === 'sentinel') {
    say('sentinel is present', sentinelPresent(process.env));
  } else if (process.argv[2] === 'guard') {
    say('sentinel is absent', sentinelAbsent(process.env));
    say('token is read-only', await tokenIsReadOnly(process.env).catch(() => false));
  } else {
    throw new Error('say which: sentinel or guard');
  }
}
