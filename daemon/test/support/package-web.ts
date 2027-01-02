import { createHash } from 'node:crypto';
import type { Json, JsonObject } from '@xinu/proto';
import { writeZip } from '../../src/documents/patch/zip.ts';
import type { FixtureWeb } from './fixture-web.ts';
import { member, sha512, tgz } from './npm-tarball.ts';

const DAY = 24 * 60 * 60_000;
export const OLD = 30;

/** One version of a made-up package of npm. `days`: how long it is out. */
export interface NpmVersion {
  days?: number;
  published?: string;
  /** More fields of its `package.json`, such as `dependencies`. */
  says?: JsonObject;
  files?: Record<string, string>;
}
/** One version of a made-up package of pip. */
export interface PipVersion {
  days?: number;
  published?: string;
  needs?: string[];
  /** The end of the name of its file. */
  tags?: string;
  python?: string;
  yanked?: boolean;
  /** It comes only as source. */
  isSource?: boolean;
}

/** The sources of packages as a test wants them, on the internet of the test. All they hold was made here. */
export class PackageWeb {
  readonly #web: FixtureWeb;
  readonly #now: () => number;
  /** The digest that the list tells, by `<name> <version>`. */
  readonly digests = new Map<string, string>();

  constructor(web: FixtureWeb, now: () => number) {
    this.#web = web;
    this.#now = now;
  }
  #day(days = OLD): string {
    return new Date(this.#now() - days * DAY).toISOString();
  }
  #json(at: string, body: Json): void {
    this.#web.set(at, { type: 'application/json', body: JSON.stringify(body) });
  }

  npm(name: string, versions: Record<string, NpmVersion>, latest = Object.keys(versions).at(-1) ?? ''): void {
    const all: Record<string, Json> = {};
    for (const [version, { says = {}, files = {} }] of Object.entries(versions)) {
      const own = { name, version, ...says };
      const bytes = tgz([
        member('package.json', JSON.stringify(own)),
        ...Object.entries({ 'index.js': `module.exports = '${name} ${version}';\n`, ...files }).map(
          ([f, text]) => member(f, text),
        ),
      ]);
      this.digests.set(`${name} ${version}`, sha512(bytes));
      this.#web.set(`registry.npmjs.org${this.npmPath(name, version)}`, {
        type: 'application/octet-stream',
        body: bytes,
      });
      all[version] = {
        ...own,
        dist: { integrity: sha512(bytes), tarball: 'https://elsewhere.example/x.tgz' },
      };
    }
    this.#json(`registry.npmjs.org/${name.replace('/', '%2f')}`, {
      ...{ name, 'dist-tags': { latest }, versions: all },
      time: Object.fromEntries(
        Object.entries(versions).map(([v, x]) => [v, x.published ?? this.#day(x.days)]),
      ),
    });
  }
  npmPath(name: string, version: string): string {
    return `/${name}/-/${name.split('/').at(-1) ?? name}-${version}.tgz`;
  }

  pip(name: string, versions: Record<string, PipVersion>): void {
    const files = Object.entries(versions).map(([version, v]) => {
      const stem = `${name.replaceAll('-', '_')}-${version}`;
      const info = `${stem}.dist-info`;
      const module = name.replaceAll('-', '_');
      const bytes = writeZip([
        [`${module}.py`, `WHO = '${name} ${version}'\n`],
        [
          `${info}/METADATA`,
          [`Metadata-Version: 2.1`, `Name: ${name}`, `Version: ${version}`]
            .concat((v.needs ?? []).map((n) => `Requires-Dist: ${n}`))
            .join('\n') + '\n',
        ],
        [`${info}/WHEEL`, 'Wheel-Version: 1.0\nGenerator: test\nRoot-Is-Purelib: true\nTag: py3-none-any\n'],
        [`${info}/RECORD`, `${module}.py,,\n${info}/METADATA,,\n${info}/WHEEL,,\n${info}/RECORD,,\n`],
      ]);
      const sha256 = createHash('sha256').update(bytes).digest();
      this.digests.set(`${name} ${version}`, `sha256-${sha256.toString('base64')}`);
      const filename = v.isSource === true ? `${stem}.tar.gz` : `${stem}-${v.tags ?? 'py3-none-any'}.whl`;
      this.#web.set(`files.pythonhosted.org/packages/${filename}`, {
        type: 'application/octet-stream',
        body: bytes,
      });
      this.#json(`pypi.org/pypi/${name}/${version}/json`, { info: { requires_dist: v.needs ?? null } });
      return {
        ...{ filename, url: `https://files.pythonhosted.org/packages/${filename}` },
        ...{ hashes: { sha256: sha256.toString('hex') }, 'upload-time': v.published ?? this.#day(v.days) },
        ...{ 'requires-python': v.python ?? null, yanked: v.yanked ?? false },
      };
    });
    this.#json(`pypi.org/simple/${name}/`, { name, files });
  }
}
