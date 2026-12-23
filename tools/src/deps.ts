import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import type { Finding } from './lib.ts';

type Deps = Record<string, string>;
interface Manifest {
  engines?: { node?: string };
  dependencies?: Deps;
  devDependencies?: Deps;
  optionalDependencies?: Deps;
  peerDependencies?: Deps;
}

const EXACT = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

export interface Direct {
  file: string;
  name: string;
  version: string;
}

export function directDependencies(root: string): Direct[] {
  const { packages } = parse(readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8')) as {
    packages: string[];
  };
  return ['.', ...packages].flatMap((dir) => {
    const file = join(dir, 'package.json');
    if (!existsSync(join(root, file))) return [];
    const m = JSON.parse(readFileSync(join(root, file), 'utf8')) as Manifest;
    return [m.dependencies, m.devDependencies, m.optionalDependencies, m.peerDependencies]
      .flatMap((d) => Object.entries(d ?? {}))
      .filter(([, version]) => version !== 'workspace:*')
      .map(([name, version]) => ({ file, name, version }));
  });
}

/** A version that is not exact, an allowed install script without a record, a pin that disagrees. */
export function checkDeps(root: string, dependenciesMd: string): Finding[] {
  const direct = directDependencies(root);
  const found: Finding[] = direct
    .filter((d) => !EXACT.test(d.version))
    .map((d) => ({ rule: 'version-range', file: d.file, note: d.name }));
  for (const d of direct) {
    if (!dependenciesMd.includes(`| \`${d.name}\` | ${d.version} |`)) {
      found.push({ rule: 'not-recorded', file: 'docs/plan/dependencies.md', note: `${d.name} ${d.version}` });
    }
  }
  const node = readFileSync(join(root, '.node-version'), 'utf8').trim();
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as Manifest;
  if (!EXACT.test(node) || manifest.engines?.node !== node) {
    found.push({ rule: 'node-pin', file: 'package.json', note: 'engines.node and .node-version differ' });
  }
  return found;
}
