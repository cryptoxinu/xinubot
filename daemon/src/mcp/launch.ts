import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { XinuError } from '../errors.ts';
import { jobEnvironment } from '../tools/shell/developer.ts';
import type { Reach } from '../tools/shell/profile.ts';
import type { LocalServer } from './config.ts';

/** One start of a local server, as the sandbox takes it. */
export interface Launch {
  commandFile: string;
  cwd: string;
  env: Record<string, string>;
  reach: Reach;
}
export interface LaunchParts {
  definition: LocalServer;
  /** The pinned copy, and the folder of this one run. */
  copy: string;
  folder: string;
  /** The values of `envSecretKeys`, by name. */
  secrets: Record<string, string>;
  /** Of the owner's folders, as real paths. */
  readRoots: string[];
  writeRoots: string[];
  owner: NonNullable<Reach['owner']>;
  /** The program that the sandbox knows as `node`, and the folder of the developer tools. */
  node: string | null;
  developer: string | null;
}

/**
 * Its secrets are in one file that it can read, and never in an argument or in the environment that other programs of the
 * Mac can see (S1). These few lines run inside the server before its own, read the file, delete it, and set the
 * variables where the server looks for them. A process that it starts later finds no file, which is no fault.
 */
const FOR_NODE = `'use strict';
const fs = require('node:fs');
const path = process.env.XINU_SECRETS;
delete process.env.XINU_SECRETS;
if (path) {
  try {
    const text = fs.readFileSync(path, 'utf8');
    fs.unlinkSync(path);
    Object.assign(process.env, JSON.parse(text));
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
}
`;
const FOR_PYTHON = `import json, os, runpy, sys
path = os.environ.pop('XINU_SECRETS', None)
if path:
    try:
        with open(path, encoding='utf-8') as f:
            values = json.load(f)
        os.remove(path)
        os.environ.update(values)
    except FileNotFoundError:
        pass
rest = sys.argv[1:]
if rest[0] == '-m':
    sys.argv = rest[1:]
    sys.path[0] = os.getcwd()
    runpy.run_module(rest[1], run_name='__main__', alter_sys=True)
else:
    sys.argv = rest
    sys.path[0] = os.path.dirname(os.path.abspath(rest[0]))
    runpy.run_path(rest[0], run_name='__main__')
`;
/** Switches of Python that take the next argument with them. */
const WITH_VALUE = new Set(['-W', '-X']);

/** For these the lines above put its secrets where it looks. Any other program has to open the files itself. */
export const isScript = (d: Pick<LocalServer, 'command'>): boolean =>
  d.command === 'node' || d.command === 'python3';

/** Writes what one start needs into its own folder. */
export function prepare(p: LaunchParts): Launch {
  const { definition: d, copy, folder, secrets } = p;
  // The one place where it may write, for as long as it runs.
  const home = join(folder, 'home');
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const write = (at: string, text: string): string => {
    writeFileSync(at, text, { mode: 0o600, flag: 'wx' });
    return at;
  };
  const env: Record<string, string> = { ...jobEnvironment(home, p.developer), ...d.env };
  const hasSecrets = Object.keys(secrets).length > 0;
  if (hasSecrets && isScript(d))
    env['XINU_SECRETS'] = write(join(home, 'secrets.json'), JSON.stringify(secrets));
  else
    for (const [name, value] of Object.entries(secrets))
      env[`${name}_FILE`] = write(join(home, `secret-${name}`), value);
  // Programs of Node take the proxy variables only when they are told to.
  if (d.networkHosts.length > 0) env['NODE_USE_ENV_PROXY'] = '1';

  const readFiles: string[] = [];
  const words = ((): string[] => {
    if (d.command === 'node') {
      if (p.node === null) throw missing('node');
      if (!hasSecrets) return [join(folder, 'node'), ...d.args];
      readFiles.push(write(join(folder, 'secrets.cjs'), FOR_NODE));
      return [join(folder, 'node'), '--require', join(folder, 'secrets.cjs'), ...d.args];
    }
    if (d.command === 'python3') {
      if (p.developer === null) throw missing('python3');
      const python = join(p.developer, 'usr/bin/python3');
      if (!hasSecrets) return [python, ...d.args];
      readFiles.push(write(join(folder, 'secrets.py'), FOR_PYTHON));
      let at = 0;
      while (d.args[at]?.startsWith('-') === true && d.args[at] !== '-m')
        at += WITH_VALUE.has(d.args[at] ?? '') ? 2 : 1;
      if (at >= d.args.length)
        throw new XinuError('invalid_argument', 'the server names no file for python3 to run');
      return [python, ...d.args.slice(0, at), join(folder, 'secrets.py'), ...d.args.slice(at)];
    }
    return [join(copy, d.command), ...d.args];
  })();
  const commandFile = write(join(folder, 'command'), `exec ${words.map(quoted).join(' ')}\n`);
  chmodSync(commandFile, 0o400);
  return {
    ...{ commandFile, cwd: copy, env },
    reach: {
      ...{ readFiles, readRoots: [copy, ...p.readRoots], writeRoots: [home, ...p.writeRoots] },
      ...{ startRoots: [copy], noStart: [], noRead: [], owner: p.owner },
    },
  };
}
const quoted = (word: string): string => `'${word.replaceAll("'", `'\\''`)}'`;
const missing = (program: string): XinuError =>
  new XinuError('unsupported', `this server needs ${program}, which is not on this Mac`);
