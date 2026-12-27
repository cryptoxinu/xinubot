/** What the checkout of the tag says of itself, which the evidence is held against. Nothing here asks a network. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DOCUMENT_ADDRESS, documentAt } from '../../daemon/src/connections/client-metadata.ts';
import { readDirectory } from '../../daemon/src/connections/directory.ts';
import { newestSchema } from '../../daemon/src/store/migrate.ts';
import { pinnedTools } from '../../tools/src/fetch-tools.ts';
import { type Exception, ROOT } from '../../tools/src/lib.ts';
import { type ResolvedPackage, loadRecorded, resolvedPackages } from '../../tools/src/licences.ts';
import { relayVersion } from '../../tools/src/vulns.ts';
import { fieldsOf, listOf, textOf } from './evidence-record.ts';

export const FLOWS = ['release-mac.yml', 'testflight.yml'] as const;
export type Flow = (typeof FLOWS)[number];

/** Each is asked only by the line that needs it, so that one that cannot be read fails that line alone. */
export interface Tree {
  commit: () => string;
  /** No file that belongs to the commit was changed after the checkout. */
  isClean: () => boolean;
  schemaVersion: () => number;
  /** Every package of the lock file. */
  packages: () => ResolvedPackage[];
  /** What else is in the apps and the kit: Swift packages, programs and models. The list has to name their licences. */
  parts: () => { name: string; version: string }[];
  licenceExceptions: () => Exception[];
  faultExceptions: () => Exception[];
  relay: () => string;
  /** The ids of the services in the directory, and what is wrong with the directory itself. */
  services: () => { ids: string[]; faults: string[] };
  /** The document that this build expects to be published. Null: this build names none. */
  document: () => { address: string; sha256: string } | null;
  workflow: (flow: Flow) => string;
}

const text = (path: string): string => readFileSync(join(ROOT, path), 'utf8');
const exceptions = (path: string): Exception[] => JSON.parse(text(path)) as Exception[];
const git = (...args: string[]): string =>
  execFileSync('git', ['-C', ROOT, ...args], { encoding: 'utf8' }).trim();

function swiftParts(): { name: string; version: string }[] {
  const files = globSync('apps/**/Package.resolved', { cwd: ROOT });
  if (files.length === 0) throw new Error('no Swift package is locked');
  return files.flatMap((file) =>
    listOf(fieldsOf(JSON.parse(text(file)))['pins']).map((pin) => {
      const { identity, state } = fieldsOf(pin);
      const { version, revision } = fieldsOf(state);
      return { name: textOf(identity), version: textOf(version ?? revision) };
    }),
  );
}

export const ourTree: Tree = {
  commit: () => git('rev-parse', 'HEAD'),
  isClean: () => git('status', '--porcelain', '--untracked-files=no') === '',
  schemaVersion: newestSchema,
  packages: () => resolvedPackages(ROOT, loadRecorded(ROOT)),
  parts: () => [
    ...swiftParts(),
    ...pinnedTools()
      .filter((t) => ['host-app', 'install-kit'].includes(t.platform))
      .map(({ name, version }) => ({ name, version })),
  ],
  licenceExceptions: () => exceptions('tools/licence-exceptions.json'),
  faultExceptions: () => exceptions('tools/vuln-exceptions.json'),
  relay: () => relayVersion(text('relay/Dockerfile')),
  services() {
    const { entries, faults } = readDirectory();
    return { ids: entries.map((e) => e.id), faults };
  },
  document() {
    const address = DOCUMENT_ADDRESS;
    if (address === null) return null;
    return { address, sha256: createHash('sha256').update(documentAt(address)).digest('hex') };
  },
  workflow: (flow) => text(`.github/workflows/${flow}`),
};
