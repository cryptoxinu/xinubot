import {
  type ApprovedPackage,
  type Choosing,
  type Coming,
  MOST_PACKAGES,
  PROVED_MS,
  type Wanted,
  cannot,
  dayOf,
  fieldOf,
  pairsOf,
  textOf,
  textsOf,
  timeOf,
} from './types.ts';
import { semver } from './semver.ts';

export const NPM_SOURCE = 'registry.npmjs.org';
export const NPM_NAME = /^(?:@[a-z\d~-][\w.~-]*\/)?[a-z\d~-][\w.~-]*$/i;
const LONGEST_NAME = 214;
const SHA512 = /(?:^|\s)(sha512-[A-Za-z\d+/]{86}==)(?:\s|$)/;

export const isNpmName = (name: string): boolean =>
  name.length <= LONGEST_NAME &&
  NPM_NAME.test(name) &&
  !name.split('/').some((x) => /^\.|^node_modules$/.test(x));

interface Version {
  name: string;
  version: string;
  integrity: string;
  published: number;
  isOld: boolean;
  /** What stands in its `package.json`, as the list repeats it. */
  says: unknown;
}
interface Named {
  versions: Version[];
  tags: unknown;
}
/** What somebody needs: in which folder of `node_modules` they look for it, and what may lie there. */
interface Need {
  from: string;
  folder: string;
  spec: string;
  isOptional: boolean;
  by: string;
  /** The package of the command or of a list that all this is for. */
  along?: string;
}

/** `npm:other@^2` is another package under this name. */
function specOf({ folder, spec, by }: Need): { name: string; range: string } {
  const [, alias] = /^npm:(.+)$/.exec(spec) ?? [];
  const at = alias === undefined ? -1 : alias.indexOf('@', 1);
  const name = alias === undefined ? folder : at < 0 ? alias : alias.slice(0, at);
  const range = alias === undefined ? spec : at < 0 ? '' : alias.slice(at + 1);
  if (!isNpmName(name) || !isNpmName(folder)) throw cannot(`${by} asks for a name that no package can have`);
  if (/[:/]/.test(range))
    throw cannot(`${by} takes ${name} from an address of its own, and only ${NPM_SOURCE} is asked`);
  return { name, range: range.trim() };
}

function namedIn(list: unknown, name: string, now: number): Named {
  const times = fieldOf(list, 'time');
  const all = (fieldOf(list, 'versions') ?? {}) as Record<string, unknown>;
  const versions = Object.entries(all).flatMap(([version, says]) => {
    const integrity = SHA512.exec(textOf(fieldOf(says, 'dist'), 'integrity'))?.[1];
    if (integrity === undefined || semver.valid(version) !== version) return [];
    const published = timeOf(textOf(times, version), now);
    if (published === null) return [];
    return [{ name, version, integrity, published, isOld: now - published >= PROVED_MS, says }];
  });
  return { versions, tags: fieldOf(list, 'dist-tags') };
}

/** The version that npm would take, but none of the last seven days as long as an older one will do. */
function chosen({ versions, tags }: Named, range: string, c: Choosing): Version | null {
  const tag = range === '' ? 'latest' : range;
  const tagged = versions.find((v) => v.version === textOf(tags, tag));
  const exact = semver.valid(range);
  if (exact !== null) return versions.find((v) => v.version === exact) ?? null;
  const wide = tag === 'latest' ? '*' : semver.validRange(range);
  if (wide === null) return tagged ?? null;
  const fitting = versions
    .filter((v) => semver.satisfies(v.version, wide))
    .sort((a, b) => semver.rcompare(a.version, b.version));
  const latest = versions.find((v) => v.version === textOf(tags, 'latest'));
  const old = fitting.filter((v) => v.isOld);
  // What is newer than the one its makers call the latest is a try of theirs.
  const settled = old.filter((v) => latest === undefined || semver.lte(v.version, latest.version));
  return (
    fitting.find((v) => c.has({ manager: 'npm', ...v })) ??
    [settled, old, fitting].flatMap(
      (some) => some.find((v) => textOf(v.says, 'deprecated') === '') ?? [],
    )[0] ??
    [settled, old, fitting].flat()[0] ??
    (tag === 'latest' ? (tagged ?? null) : null)
  );
}

/** `os` and `cpu` name what it is for, or with `!` what it is not for. */
function isFor(says: unknown, field: string, mine: string): boolean {
  const list = textsOf(fieldOf(says, field));
  if (list.includes(`!${mine}`)) return false;
  const named = list.filter((x) => !x.startsWith('!'));
  return named.length === 0 || named.includes(mine) || named.includes('any');
}

function needsOf(v: Version, from: string, along: string): Need[] {
  const optional = new Set(pairsOf(fieldOf(v.says, 'optionalDependencies')).map(([name]) => name));
  const peers = fieldOf(v.says, 'peerDependenciesMeta');
  const need = ([folder, spec]: [string, string], isOptional: boolean): Need => ({
    ...{ from, folder, spec, isOptional, along },
    by: `${v.name} ${v.version}`,
  });
  return [
    ...pairsOf(fieldOf(v.says, 'dependencies'))
      .filter(([name]) => !optional.has(name))
      .map((x) => need(x, false)),
    ...pairsOf(fieldOf(v.says, 'optionalDependencies')).map((x) => need(x, true)),
    ...pairsOf(fieldOf(v.says, 'peerDependencies'))
      .filter(([name]) => fieldOf(fieldOf(peers, name), 'optional') !== true)
      .map((x) => need(x, false)),
  ];
}

/** The folders in which Node looks from this one, the nearest first. */
function* levels(from: string): Generator<string> {
  for (let at = from; at !== ''; at = at.slice(0, Math.max(0, at.lastIndexOf('node_modules/') - 1)))
    yield `${at}/`;
  yield '';
}

/**
 * All that would come with these packages, each with its place under `node_modules`. It reads the list of each name and
 * no package. Nothing is asked of the program npm, which would run what the packages bring.
 */
export async function npmTree(
  wanted: readonly Wanted[],
  c: Choosing & { platform: { os: string; cpu: string } },
): Promise<Coming> {
  const lists = new Map<string, Promise<Named>>();
  const listOf = (name: string): Promise<Named> => {
    const mine =
      lists.get(name) ??
      c
        .read(new URL(`https://${NPM_SOURCE}/${name.replace('/', '%2f')}`), 'application/json')
        .then((list) => namedIn(list, name, c.now));
    lists.set(name, mine);
    return mine;
  };
  const placed = new Map<string, Version & Pick<ApprovedPackage, 'along' | 'calledAs'>>();
  const isMet = (name: string, range: string, there: Version): boolean =>
    there.name === name &&
    (range === '' ||
      range === 'latest' ||
      semver.validRange(range) === null ||
      semver.satisfies(there.version, range));

  let open: Need[] = wanted.map(({ name, spec }) => ({
    ...{ from: '', folder: name, spec, isOptional: false },
    by: 'the command',
  }));
  while (open.length > 0) {
    const round = open.map((need) => ({ need, ...specOf(need) }));
    // All of a round at once; an error is met below, in the order of the needs.
    await Promise.allSettled(round.map(({ name }) => listOf(name)));
    open = [];
    for (const { need, name, range } of round) {
      const { from, folder, by, isOptional } = need;
      const above = [...levels(from)].map((l) => placed.get(`${l}node_modules/${folder}`)).find(Boolean);
      if (above !== undefined && isMet(name, range, above)) continue;
      const v = chosen(await listOf(name), range, c);
      const fits = v !== null && isFor(v.says, 'os', c.platform.os) && isFor(v.says, 'cpu', c.platform.cpu);
      if (!fits && isOptional) continue;
      if (v === null)
        throw cannot(
          `${NPM_SOURCE} has no ${name}${range === '' ? '' : ` ${range}`}, which ${by} asks for`,
          'not_found',
        );
      if (!fits) throw cannot(`${name} ${v.version} is not made for this Mac`);
      // At the top when the name is free there. Else right below whoever needs it, where it is in nobody's way.
      const top = `node_modules/${folder}`;
      const path = placed.has(top) ? `${from === '' ? '' : `${from}/`}node_modules/${folder}` : top;
      if (placed.has(path)) throw cannot(`the command asks for two versions of ${folder}`);
      const { along } = need;
      placed.set(path, {
        ...v,
        ...(along === undefined ? {} : { along }),
        ...(folder === name ? {} : { calledAs: folder }),
      });
      if (placed.size > MOST_PACKAGES)
        throw cannot(`more than ${MOST_PACKAGES} packages would come with this`);
      open.push(...needsOf(v, path, along ?? `${v.name} ${v.version}`));
    }
  }

  const all = new Map<string, ApprovedPackage & { at: string[] }>();
  for (const [path, v] of placed) {
    const key = `${v.name}@${v.version}`;
    const one = all.get(key) ?? {
      ...{ manager: 'npm' as const, name: v.name, version: v.version, source: NPM_SOURCE },
      ...{ integrity: v.integrity, published: dayOf(v.published), at: [] as string[] },
      ...(v.along === undefined ? {} : { along: v.along }),
    };
    if (v.calledAs !== undefined) one.calledAs ??= v.calledAs;
    one.at.push(path);
    all.set(key, one);
  }
  const young = [...placed.values()].filter((v) => !v.isOld).map((v) => `${v.name} ${v.version}`);
  return { packages: [...all.values()], young: [...new Set(young)] };
}

/** Where the source keeps the file of a version. Its digest says whether that is the one. */
export const npmFile = ({ name, version }: Pick<ApprovedPackage, 'name' | 'version'>): URL =>
  new URL(`https://${NPM_SOURCE}/${name}/-/${name.split('/').at(-1) ?? name}-${version}.tgz`);

/** What the `package.json` of a folder asks for. */
export function npmList(text: string): Wanted[] {
  let list: unknown;
  try {
    list = JSON.parse(text);
  } catch {
    throw cannot('the package.json is no JSON', 'invalid_argument');
  }
  return ['dependencies', 'devDependencies', 'optionalDependencies'].flatMap((field) =>
    pairsOf(fieldOf(list, field)).map(([name, spec]) => ({ manager: 'npm' as const, name, spec })),
  );
}
