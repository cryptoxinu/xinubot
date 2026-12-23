import { XinuError } from './errors.ts';

/** The one option Xinu Host gives the runtime: no signal opens the inspector. */
export const RUNTIME_OPTIONS: readonly string[] = ['--disable-sigusr1'];
const FORBIDDEN = /^(NODE_|DYLD_|LD_)/;

/** Step `guard` of a release: the runtime runs with nothing that could bring foreign code in (SEC-014). */
export function checkRuntime(p: {
  env: NodeJS.ProcessEnv;
  execArgv: readonly string[];
  argv: readonly string[];
}): void {
  const name = Object.keys(p.env).find((k) => FORBIDDEN.test(k));
  if (name !== undefined) throw new XinuError('policy_blocked', `the environment holds ${name}`);
  if (JSON.stringify(p.execArgv) !== JSON.stringify(RUNTIME_OPTIONS))
    throw new XinuError('policy_blocked', 'the runtime was started with other options');
  if (p.argv.length > 2) throw new XinuError('policy_blocked', 'the daemon takes no arguments');
}
