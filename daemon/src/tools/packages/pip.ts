import { type PythonHere, fitOf, markersOf, wheelOf } from './python-mac.ts';
import { type Requirement, pythonName, requirementOf } from './python-requirements.ts';
import {
  type Specifier,
  asksForTry,
  comparePython,
  fitsAll,
  isPythonVersion,
  isTryOut,
  specifiersOf,
} from './python-versions.ts';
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
  textOf,
  textsOf,
  timeOf,
} from './types.ts';

export const PIP_SOURCE = 'pypi.org';
/** Where that source keeps the files. */
export const PIP_FILES = 'files.pythonhosted.org';
const SIMPLE = 'application/vnd.pypi.simple.v1+json';
/** The versions agree after a few rounds, or they never do. */
const MOST_ROUNDS = 100;
const COMMAND = 'the command';

interface Wheeled {
  version: string;
  integrity: string;
  published: number;
  isOld: boolean;
  file: string;
  url: string;
}
/** Who asks for a package, and with what. */
interface Asked {
  specifiers: Specifier[];
  by: string;
}

/** The digest as our list of approved packages writes it. */
const integrityOf = (hex: string): string | null =>
  /^[a-f\d]{64}$/i.test(hex) ? `sha256-${Buffer.from(hex, 'hex').toString('base64')}` : null;

/** The best file of each version for this Python. A version that comes only as source would have to be built, so it has none. */
function filesIn(list: unknown, name: string, python: PythonHere, now: number): Wheeled[] {
  const best = new Map<string, { fit: number; one: Wheeled }>();
  const files = fieldOf(list, 'files');
  for (const file of Array.isArray(files) ? (files as unknown[]) : []) {
    const wheel = wheelOf(textOf(file, 'filename'));
    if (wheel === null || pythonName(wheel.name) !== name || !isPythonVersion(wheel.version)) continue;
    const integrity = integrityOf(textOf(fieldOf(file, 'hashes'), 'sha256'));
    const fit = fitOf(wheel, python);
    // `yanked`: its makers took it back.
    const isBack = ![undefined, false].includes(fieldOf(file, 'yanked') as undefined | false);
    if (integrity === null || fit === null || isBack) continue;
    const needs = specifiersOf(textOf(file, 'requires-python'));
    if (needs === null || !fitsAll(python.full, needs)) continue;
    if (fit <= (best.get(wheel.version)?.fit ?? 0)) continue;
    const published = timeOf(textOf(file, 'upload-time'), now);
    if (published === null) continue;
    best.set(wheel.version, {
      fit,
      one: {
        ...{ version: wheel.version, integrity, published, isOld: now - published >= PROVED_MS },
        ...{ file: textOf(file, 'filename'), url: textOf(file, 'url') },
      },
    });
  }
  return [...best.values()].map((x) => x.one).sort((a, b) => comparePython(b.version, a.version));
}

function chosen(name: string, all: readonly Wheeled[], asked: readonly Asked[], c: Choosing): Wheeled | null {
  const specifiers = asked.flatMap((a) => a.specifiers);
  const fitting = all.filter((x) => fitsAll(x.version, specifiers));
  const settled = asksForTry(specifiers) ? fitting : fitting.filter((x) => !isTryOut(x.version));
  const some = settled.length > 0 ? settled : fitting;
  return (
    some.find((x) => c.has({ manager: 'pip', name, integrity: x.integrity })) ??
    some.find((x) => x.isOld) ??
    some[0] ??
    null
  );
}

const simpleList = (name: string): URL => new URL(`https://${PIP_SOURCE}/simple/${name}/`);

/**
 * All that would come with these packages. One version of each name serves everybody, as Python wants it; when none can,
 * it says who asks for what. It reads the lists and what each version says it needs, and no package.
 */
export async function pipSet(
  wanted: readonly Wanted[],
  c: Choosing & { python: PythonHere },
): Promise<Coming> {
  const env = markersOf(c.python);
  const roots = wanted.map(({ name, spec }) => {
    const r = requirementOf(`${name}${spec}`);
    if (r === null)
      throw cannot(`the command asks for ${name} in a way that is not understood here`, 'invalid_argument');
    return r;
  });
  const lists = new Map<string, Promise<Wheeled[]>>();
  const listOf = (name: string): Promise<Wheeled[]> => {
    const mine =
      lists.get(name) ??
      c.read(simpleList(name), SIMPLE).then((list) => {
        if (list === null) throw cannot(`${PIP_SOURCE} has no ${name}`, 'not_found');
        return filesIn(list, name, c.python, c.now);
      });
    lists.set(name, mine);
    return mine;
  };
  const said = new Map<string, Promise<Requirement[]>>();
  const needsOf = (name: string, version: string): Promise<Requirement[]> => {
    const key = `${name}/${version}`;
    const mine =
      said.get(key) ??
      c.read(new URL(`https://${PIP_SOURCE}/pypi/${name}/${version}/json`), 'application/json').then((list) =>
        textsOf(fieldOf(fieldOf(list, 'info'), 'requires_dist')).map((line) => {
          const r = requirementOf(line);
          if (r === null)
            throw cannot(`${name} ${version} asks for something in a way that is not understood here`);
          return r;
        }),
      );
    said.set(key, mine);
    return mine;
  };

  let picked = new Map<string, Wheeled>();
  /** Versions that ask for what cannot be had together with the rest, as `<name> <version>`. An older one may ask for less. */
  const leftOut = new Set<string>();
  let first: Error | null = null;
  for (let round = 0; round < MOST_ROUNDS; round++) {
    const asked = new Map<string, Asked[]>();
    const extras = new Map<string, Set<string>>();
    const seen = new Set<string>();
    /** By the name of each package: the one of the command that brought it here first. */
    const along = new Map<string, string>();
    const ask = (r: Requirement, by: string): string => {
      asked.set(r.name, [...(asked.get(r.name) ?? []), { specifiers: r.specifiers, by }]);
      extras.set(r.name, new Set([...(extras.get(r.name) ?? []), ...r.extras]));
      return r.name;
    };
    // Whoever is reached from the command with the versions of the last round. What nobody asks for any more falls out.
    let open = roots.filter((r) => r.counts(env, [])).map((r) => ask(r, COMMAND));
    for (const name of open) along.set(name, name);
    while (open.length > 0) {
      const names = [...new Set(open)].filter((name) => {
        const key = `${name}[${[...(extras.get(name) ?? [])].sort().join(',')}]`;
        return !seen.has(key) && seen.add(key);
      });
      if (asked.size > MOST_PACKAGES)
        throw cannot(`more than ${MOST_PACKAGES} packages would come with this`);
      await Promise.allSettled(names.map(listOf));
      const here = names.flatMap((name) => {
        const one = picked.get(name);
        return one === undefined ? [] : [{ name, one }];
      });
      await Promise.allSettled(here.map(({ name, one }) => needsOf(name, one.version)));
      open = [];
      for (const { name, one } of here)
        for (const r of await needsOf(name, one.version))
          if (r.counts(env, [...(extras.get(name) ?? [])])) {
            open.push(ask(r, `${name} ${one.version}`));
            if (!along.has(r.name)) along.set(r.name, along.get(name) ?? name);
          }
    }

    const now = new Map<string, Wheeled>();
    let isOver = false;
    for (const [name, by] of asked) {
      const all = await listOf(name);
      const left = all.filter((x) => !leftOut.has(`${name} ${x.version}`));
      const one = chosen(name, left, by, c);
      if (one !== null) {
        now.set(name, one);
        continue;
      }
      first ??= noneFits(name, all, by);
      const other = by.findLast((a) => a.by !== COMMAND && a.specifiers.length > 0);
      if (other === undefined || all.length === 0) throw first;
      leftOut.add(other.by);
      isOver = true;
      break;
    }
    if (isOver) {
      picked = new Map();
      continue;
    }
    const isSame =
      now.size === picked.size && [...now].every(([name, x]) => picked.get(name)?.version === x.version);
    if (isSame) return told(now, along);
    picked = now;
  }
  throw (
    first ??
    cannot('no versions of these packages were found that fit together; name fixed versions', 'conflict')
  );
}

function noneFits(name: string, all: readonly Wheeled[], asked: readonly Asked[]): Error {
  if (all.length === 0)
    return cannot(
      `no version of ${name} is ready for the Python of this Mac; building one from its source is not done`,
    );
  const wants = asked
    .filter((a) => a.specifiers.length > 0)
    .map((a) => `${a.by} asks for ${name} ${a.specifiers.map((s) => s.op + s.version).join(', ')}`);
  return cannot(
    `${wants.join('; ')}; no version that is there fits`,
    wants.length > 1 ? 'conflict' : 'not_found',
  );
}

function told(picked: ReadonlyMap<string, Wheeled>, along: ReadonlyMap<string, string>): Coming {
  const all = [...picked].map(([name, x]) => ({ name, x }));
  const withWhom = (name: string): Pick<ApprovedPackage, 'along'> => {
    const root = along.get(name) ?? name;
    return root === name ? {} : { along: `${root} ${picked.get(root)?.version ?? ''}` };
  };
  return {
    packages: all.map(({ name, x }): ApprovedPackage => ({
      ...{ manager: 'pip', name, version: x.version, source: PIP_SOURCE },
      ...{ integrity: x.integrity, published: dayOf(x.published) },
      ...withWhom(name),
    })),
    young: all.filter(({ x }) => !x.isOld).map(({ name, x }) => `${name} ${x.version}`),
  };
}

/** The file with exactly these bytes, by the list as it is now. Null: the source has it no more. */
export function pipFile(
  list: unknown,
  { name, version, integrity }: Pick<ApprovedPackage, 'name' | 'version' | 'integrity'>,
): { file: string; url: URL } | null {
  const files = fieldOf(list, 'files');
  for (const one of Array.isArray(files) ? (files as unknown[]) : []) {
    const file = textOf(one, 'filename');
    const wheel = wheelOf(file);
    const url = URL.parse(textOf(one, 'url'));
    if (integrityOf(textOf(fieldOf(one, 'hashes'), 'sha256')) !== integrity) continue;
    if (wheel === null || pythonName(wheel.name) !== name || wheel.version !== version) continue;
    if (url?.protocol === 'https:' && url.host === PIP_FILES) return { file, url };
  }
  return null;
}
export const pipList = { url: simpleList, accept: SIMPLE };

/** The lines of a `requirements.txt`. An option in one could name another source, so it is refused. */
export function pipRequirements(text: string): Wanted[] {
  return text.split(/\r?\n/).flatMap((line) => {
    const said = line.replace(/(?:^|\s)#.*$/, '').trim();
    if (said === '') return [];
    if (said.startsWith('-') || requirementOf(said) === null)
      throw cannot(
        'the list of packages has a line that is not understood here: only names with versions are',
        'invalid_argument',
      );
    return [{ manager: 'pip' as const, name: said, spec: '' }];
  });
}
