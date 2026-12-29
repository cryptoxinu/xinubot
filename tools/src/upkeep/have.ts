import { globSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { directDependencies } from '../deps.ts';
import type { PinnedTool } from '../fetch-tools.ts';
import { linkVersions, relayVersion } from '../vulns.ts';

/** Something of a repository at GitHub, at the version that we have. */
export interface Pinned {
  name: string;
  repository: string;
  have: string;
  /** The day on which its maker was seen to mark every release as a first try. Then the mark says nothing. */
  allMarkedFirstTry?: string;
  held?: NonNullable<PinnedTool['held']>;
}
interface Ends {
  on: string;
  ids: string[];
}
/** All that Xinu Bot stands on, read out of the files that say so. */
export interface Have {
  node: string;
  /** The machines that jobs run on. */
  systems: string[];
  xcode: string;
  actions: Pinned[];
  swift: Pinned[];
  programs: Pinned[];
  packages: { name: string; have: string }[];
  /** The file that proves where a release comes from. */
  roots: unknown;
  ends: { name: string; have: string; on: string }[];
  /** The day of the oldest page behind each file that a person keeps. */
  read: { file: string; on: string }[];
}

interface Ages {
  node: { major: number; ends: string; read: string };
  models: { read: string; ends: Ends[] }[];
}
interface Vendors {
  vendors: { limitsFrom: { on: string }; pricesFrom: { on: string }; models: { id: string }[] }[];
}
const [AGES, VENDORS] = ['daemon/data/ages.json', 'daemon/data/vendor-models.json'];
const oldest = (days: string[]): string => days.sort()[0] ?? '';
const unique = <T>(of: T[], key: (one: T) => string): T[] => [
  ...new Map(of.map((x) => [key(x), x])).values(),
];
const repositoryIn = (url: string): string | undefined =>
  /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?(?:\/|$)/.exec(url)?.[1];

export function haveOf(root: string): Have {
  const text = (path: string): string => readFileSync(join(root, path), 'utf8');
  const json = <T>(path: string): T => JSON.parse(text(path)) as T;
  const flows = [
    ...readdirSync(join(root, '.github/workflows')).map((name) => text(`.github/workflows/${name}`)),
    ...globSync('.github/actions/*/action.yml', { cwd: root }).map(text),
  ].join('\n');
  const all = (from: string, pattern: RegExp): string[][] =>
    [...from.matchAll(pattern)].map((m) => m.slice(1));

  const actions = all(flows, /uses: ([\w.-]+\/[\w.-]+)[\w./-]*@[0-9a-f]{40} # v([\d.]+)/g).map(
    ([repository = '', have = '']) => ({ name: repository, repository, have }),
  );
  const swift = globSync('apps/**/Package.resolved', { cwd: root, exclude: ['**/.build/**'] })
    .flatMap((path) => json<{ pins: { location: string; state: { version?: string } }[] }>(path).pins)
    .flatMap(({ location, state: { version } }) => {
      const repository = repositoryIn(location);
      return repository === undefined || version === undefined
        ? []
        : [{ name: repository, repository, have: version }];
    });
  const tools = json<PinnedTool[]>('tools/pinned-tools.json').flatMap(
    ({ name, version, url, allMarkedFirstTry: seen, held }) => {
      const repository = repositoryIn(url);
      if (repository === undefined) return [];
      return [
        {
          ...{ name, repository, have: version },
          ...(seen === undefined ? {} : { allMarkedFirstTry: seen }),
          ...(held === undefined ? {} : { held }),
        },
      ];
    },
  );
  const sdk = json<{ package: string; version: string }>('daemon/src/runtime/claude-plan/sdk-pins.json');
  const ages = json<Ages>(AGES);
  const { vendors } = json<Vendors>(VENDORS);
  const listed = new Set(vendors.flatMap((v) => v.models.map((m) => m.id)));
  return {
    node: text('.node-version').trim(),
    systems: unique(all(flows, /runs-on: ((?:ubuntu|macos|xcode)-[\d.]+)/g).flat(), String),
    xcode: all(flows, /Xcode_([\d.]+)\.app/g)[0]?.[0] ?? '',
    actions: unique(actions, (a) => `${a.name} ${a.have}`),
    swift: unique(swift, (s) => `${s.name} ${s.have}`),
    programs: [
      ...unique(tools, (p) => p.name),
      { name: 'iroh-relay', repository: 'n0-computer/iroh', have: relayVersion(text('relay/Dockerfile')) },
      {
        name: 'iroh-ffi',
        repository: 'n0-computer/iroh-ffi',
        have: linkVersions(text('apps/shared/Packages/XinuLink/Package.swift')).ffi,
      },
    ],
    packages: unique(
      [
        ...directDependencies(root).map(({ name, version }) => ({ name, have: version })),
        { name: sdk.package, have: sdk.version },
      ],
      (p) => `${p.name} ${p.have}`,
    ),
    roots: json('daemon/src/update/trusted-root.json'),
    ends: [
      { name: 'node', have: String(ages.node.major), on: ages.node.ends },
      ...ages.models.flatMap((m) =>
        m.ends.flatMap(({ on, ids }) =>
          ids.filter((id) => listed.has(id)).map((id) => ({ name: id, have: 'listed', on })),
        ),
      ),
    ],
    read: [
      { file: AGES, on: oldest([ages.node.read, ...ages.models.map((m) => m.read)]) },
      { file: VENDORS, on: oldest(vendors.flatMap((v) => [v.limitsFrom.on, v.pricesFrom.on])) },
    ],
  };
}
