import { XinuError } from './errors.ts';

/** The one option Xinu Host gives the runtime: no signal opens the inspector. */
export const RUNTIME_OPTIONS: readonly string[] = ['--disable-sigusr1'];
/**
 * What Xinu Host tells the daemon: where it listens, its name on the private network, and its data folder. The tests of
 * both sides read `start-arguments.json`, so a word that one of them does not know is found there.
 */
const OPTIONS: readonly string[] = ['--port', '--name', '--data'];
/** The one word without a value, and always the last one: the daemon only says what is wrong (R-542). */
const RESCUE = '--rescue';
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
  const given = p.argv.slice(2);
  const pairs = given.at(-1) === RESCUE ? given.slice(0, -1) : given;
  if (pairs.length % 2 !== 0 || pairs.some((a, i) => i % 2 === 0 && !OPTIONS.includes(a)))
    throw new XinuError('policy_blocked', 'the daemon was started with other arguments');
}
