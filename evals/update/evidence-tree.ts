/** What the checkout of the tag says of itself, which the evidence is held against. Nothing here asks a network. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DOCUMENT_ADDRESS, documentAt } from '../../daemon/src/connections/client-metadata.ts';
import { type LeftOut, readDirectory } from '../../daemon/src/connections/directory.ts';
import { newestSchema } from '../../daemon/src/store/migrate.ts';
import { releaseFiles } from '../../tools/src/build.ts';
import { CLIENT_FILES } from '../../tools/src/client-app.ts';
import { pinnedTools } from '../../tools/src/fetch-tools.ts';
import { hostFiles } from '../../tools/src/host-contents.ts';
import { type Exception, ROOT } from '../../tools/src/lib.ts';
import { type ResolvedPackage, loadRecorded, resolvedPackages } from '../../tools/src/licences.ts';
import { type MakersVersions, makersVersions } from '../../tools/src/vulns.ts';
import type { App } from './evidence-lists.ts';
import { fieldsOf, listOf, textOf } from './evidence-record.ts';

export const FLOWS = ['release-mac.yml', 'release-offer.yml', 'testflight.yml'] as const;
export type Flow = (typeof FLOWS)[number];

/** Something in the apps or the kit that is no package of the lock file. */
export interface Part {
  name: string;
  version: string;
  /** Where it was fetched. */
  source: string;
  /** What fixes its content: the commit of a Swift package, the SHA-256 of a file. */
  digest: string;
}

/** Each is asked only by the line that needs it, so that one that cannot be read fails that line alone. */
export interface Tree {
  commit: () => string;
  /** No file that belongs to the commit was changed after the checkout. */
  isClean: () => boolean;
  schemaVersion: () => number;
  /** Every package of the lock file. */
  packages: () => ResolvedPackage[];
  /** What else is in the apps and the kit: Swift packages, programs and models. The list has to name their licences. */
  parts: () => Part[];
  licenceExceptions: () => Exception[];
  faultExceptions: () => Exception[];
  makers: () => MakersVersions;
  /** Every file that the signed app has, by its place in it. */
  files: (app: App) => string[];
  /** The ids of the services in the directory, what is wrong with it, and what this build leaves out. */
  services: () => { ids: string[]; faults: string[]; leftOut: LeftOut[] };
  /** The document that this build expects to be published. Null: this build names none. */
  document: () => { address: string; sha256: string } | null;
  workflow: (flow: Flow) => string;
}

const text = (path: string): string => readFileSync(join(ROOT, path), 'utf8');
const exceptions = (path: string): Exception[] => JSON.parse(text(path)) as Exception[];
const git = (...args: string[]): string =>
  execFileSync('git', ['-C', ROOT, ...args], { encoding: 'utf8' }).trim();

const MANIFESTS = 'apps/**/Package.swift';

/** Treat comments as whitespace, including nested block comments. A quoted URL is a single token. */
function swiftTokens(manifest: string): string[] {
  const tokens: string[] = [];
  // An interpolation can itself quote a URL. Refuse its opening string before // can become a comment.
  const token = /\/\/[^\r\n]*|\/\*|#"|"""|"(?:[^"\\\r\n]|\\[^\r\n(])*"|`\w+`|\w+|\S/g;
  const boundary = /\/\*|\*\//g;
  for (let match = token.exec(manifest); match !== null; match = token.exec(manifest)) {
    const word = match[0];
    if (word.startsWith('//')) continue;
    if (word === '/*') {
      boundary.lastIndex = token.lastIndex;
      let depth = 1;
      while (depth > 0) {
        const next = boundary.exec(manifest);
        if (next === null) throw new Error('a Swift package has an unfinished comment');
        depth += next[0] === '/*' ? 1 : -1;
      }
      token.lastIndex = boundary.lastIndex;
    } else {
      if (word === '"' || word === '#"' || word === '"""')
        throw new Error('a Swift package must have a literal source');
      tokens.push(word.startsWith('`') ? word.slice(1, -1) : word);
    }
  }
  return tokens;
}

/** Accept only the source forms we can account for without executing the manifest. */
function checkSwiftSources(manifest: string, sources: ReadonlySet<string>): void {
  const tokens = swiftTokens(manifest);
  if (tokens.includes('binaryTarget'))
    throw new Error('a Swift package brings an archive that no list names');
  for (const [i, word] of tokens.entries()) {
    if (word !== 'package' || tokens[i - 1] !== '.') continue;
    const error = 'a Swift package must have a literal source';
    if (tokens[i + 1] !== '(') throw new Error(error);
    let at = i + 2;
    if (tokens[at] === 'name') {
      const [, colon, name = '', comma] = tokens.slice(at, at + 4);
      if (colon !== ':' || !/^"[^"\\]*"$/.test(name) || comma !== ',') throw new Error(error);
      at += 4;
    }
    const [kind = '', colon, literal = '', end] = tokens.slice(at, at + 4);
    if (!['path', 'url', 'id'].includes(kind) || colon !== ':' || (end !== ',' && end !== ')'))
      throw new Error(error);
    const source = /^"([^"\\]+)"$/.exec(literal)?.[1];
    if (source === undefined) throw new Error(error);
    if (kind !== 'path' && !sources.has(source)) throw new Error('a Swift package is named and not locked');
  }
}

/**
 * The Swift packages of others that are locked below `root`. A manifest that names one which no lock file has, or an archive
 * by its address, would put something into an app that the list does not know, so it is an error.
 */
export function swiftParts(root: string): Part[] {
  const read = (file: string): string => readFileSync(join(root, file), 'utf8');
  const files = globSync('apps/**/Package.resolved', { cwd: root });
  if (files.length === 0) throw new Error('no Swift package is locked');
  const parts = files.flatMap((file) =>
    listOf(fieldsOf(JSON.parse(read(file)))['pins']).map((pin) => {
      const { identity, location, state } = fieldsOf(pin);
      const { version, revision } = fieldsOf(state);
      return {
        ...{ name: textOf(identity), version: textOf(version ?? revision) },
        ...{ source: textOf(location), digest: textOf(revision) },
      };
    }),
  );
  const sources = new Set(parts.map((p) => p.source));
  for (const file of globSync(MANIFESTS, { cwd: root })) checkSwiftSources(read(file), sources);
  return parts;
}

export const ourTree: Tree = {
  commit: () => git('rev-parse', 'HEAD'),
  isClean: () => git('status', '--porcelain', '--untracked-files=no') === '',
  schemaVersion: newestSchema,
  packages: () => resolvedPackages(ROOT, loadRecorded(ROOT)),
  parts: () => [
    ...swiftParts(ROOT),
    ...pinnedTools()
      .filter((t) => ['host-app', 'install-kit'].includes(t.platform))
      .map(({ name, version, url, sha256 }) => ({ name, version, source: url, digest: sha256 })),
  ],
  licenceExceptions: () => exceptions('tools/licence-exceptions.json'),
  faultExceptions: () => exceptions('tools/vuln-exceptions.json'),
  makers: () => makersVersions(text),
  files: (app) => (app === 'host' ? hostFiles(releaseFiles()) : [...CLIENT_FILES].sort()),
  services() {
    const { entries, faults, leftOut } = readDirectory();
    return { ids: entries.map((e) => e.id), faults, leftOut };
  },
  document() {
    const address = DOCUMENT_ADDRESS;
    if (address === null) return null;
    return { address, sha256: createHash('sha256').update(documentAt(address)).digest('hex') };
  },
  workflow: (flow) => text(`.github/workflows/${flow}`),
};
