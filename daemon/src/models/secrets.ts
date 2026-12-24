import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { XinuError } from '../errors.ts';
import type { DaemonModule } from '../host.ts';
import { STUB } from '../ports.ts';
import type { SecretSource, Wire } from './types.ts';

/**
 * Tokens of a subscription or of a sign-in, which are never sent. A compatible endpoint may use a signed token as its
 * ordinary key, so that form is refused only for the three vendors.
 */
export function isSubscriptionToken(key: string, wire: Wire): boolean {
  if (/^sk-ant-(?!api|admin)/i.test(key) || /^(ya29\.|sess-)/.test(key)) return true;
  return wire !== 'openai_compatible' && /^eyJ[\w-]+\./.test(key);
}

const refuse = (why: string): never => {
  throw new XinuError('permission_missing', `the file with the development keys ${why}`);
};

/** Keys for development: a JSON object of names and values, readable by this account alone and in no repository. */
export class FileSecretSource implements SecretSource {
  readonly [STUB] = true;
  readonly #path: string | undefined;

  constructor(path: string | undefined) {
    this.#path = path;
    if (path !== undefined) this.#check(path);
  }

  #check(path: string): void {
    const s = lstatSync(path, { throwIfNoEntry: false });
    if (s === undefined) return refuse('does not exist');
    if (!s.isFile()) refuse('is not a plain file');
    if (s.uid !== process.getuid?.() || (s.mode & 0o777) !== 0o600)
      refuse('must have mode 0600 and be yours');
    for (let dir = dirname(realpathSync(path)); ; dir = dirname(dir)) {
      if (existsSync(join(dir, '.git'))) refuse('must not lie in a repository');
      if (dir === dirname(dir)) return;
    }
  }

  get(name: string): Promise<string> {
    return Promise.resolve().then(() => {
      const missing = (): never => {
        throw new XinuError('provider_auth', `there is no key named ${name}`);
      };
      if (this.#path === undefined) return missing();
      this.#check(this.#path);
      let keys: unknown;
      try {
        keys = JSON.parse(readFileSync(this.#path, 'utf8'));
      } catch {
        return refuse('is not valid JSON'); // the error of the parser would quote the file
      }
      const key = (keys as Record<string, unknown> | null)?.[name];
      return typeof key === 'string' && key !== '' ? key : missing();
    });
  }
}

/** Stands in for the helper of L08. A release build refuses it. */
export const fileSecretsModule = (path: string | undefined): DaemonModule => ({
  name: 'dev-secrets',
  core: false,
  requires: [],
  wire: (h) => h.provide('secretSource', new FileSecretSource(path)),
});
