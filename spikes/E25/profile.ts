import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { ownRuntime } from '../../daemon/src/tools/shell/runtime.ts';

const text = (s: string): string => `"${s.replace(/[\\"]/g, '\\$&')}"`;
const each = (kind: 'literal' | 'subpath' | 'path-ancestors', all: readonly string[]): string =>
  all.map((p) => `(${kind} ${text(p)})`).join(' ');

const HOUSE_FOLDER = '../../apps/mac/Packages/DaemonHost/Sources/House';
const PRODUCT = join(import.meta.dirname, HOUSE_FOLDER, 'HouseSandbox.swift');
/** That of `xinu-near` (R-631). Its half of Xinu Host is a slice of its own. */
export const NEAR = join(import.meta.dirname, HOUSE_FOLDER, 'NearSandbox.swift');
/** Beside the bundle in the kit for the server, which has no sources (`kit.ts`). */
export const RULES = 'house-rules.sb';
/** The profile that ships, out of the source of Xinu Host. */
export function rules(): string {
  const beside = join(import.meta.dirname, RULES);
  if (existsSync(beside)) return readFileSync(beside, 'utf8');
  return rulesOf(PRODUCT);
}
export function rulesOf(file: string): string {
  const source = readFileSync(file, 'utf8');
  const [, found] = /static let rules = """\n([\s\S]*?)\n *"""/.exec(source) ?? [];
  if (found === undefined) throw new Error(`the profile is not in ${file}`);
  return found.replace(/^ {4}/gm, '');
}

export interface Given {
  /** The one program that starts: Node, or a probe in its place. */
  program: string;
  /** What that program needs beside itself. The Node that ships needs nothing. */
  libraries?: readonly string[];
  /** The file of `xinu-house` itself, if there is one. */
  files: readonly string[];
  /** `house/` of the data folder. */
  dir: string;
  /** For the simulated house alone, which lives on this Mac. */
  loopback?: boolean;
  /** Rules to try on top. The last one that fits wins. */
  more?: readonly string[];
}

/** The profile that ships, filled in, with what a trial needs on top. */
export function houseProfile(g: Given): string {
  const [program, dir] = [realpathSync(g.program), realpathSync(g.dir)];
  const [script = program, ...others] = g.files.map((f) => realpathSync(f));
  if (others.length > 0) throw new Error('the profile has room for one file');
  const libraries = (g.libraries ?? []).map((f) => realpathSync(f));
  return [
    rules()
      .replaceAll('@PROGRAM@', () => text(program))
      .replaceAll('@SCRIPT@', () => text(script))
      .replaceAll('@HOUSE@', () => text(dir)),
    ...(libraries.length === 0
      ? []
      : [
          `(allow file-read* file-map-executable ${each('subpath', libraries)})`,
          `(allow file-read-metadata ${each('path-ancestors', libraries)})`,
        ]),
    ...(g.loopback === true
      ? ['(allow network-outbound (remote udp4 "localhost:*") (remote udp6 "localhost:*"))']
      : []),
    ...(g.more ?? []),
  ].join('\n');
}

/** Node as it runs here, with the libraries that a Node of a package manager has beside it. */
export const nodeHere = (): { program: string; libraries: readonly string[] } => ownRuntime();
export const SANDBOX = '/usr/bin/sandbox-exec';
