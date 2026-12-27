import { extname } from 'node:path';
import type { Json, JsonObject } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { SKILL_FILE, readSkill } from '../../skills/folder.ts';
import type { PinnedFile } from '../pinned-copy.ts';
import { bytesIn, jsonIn, textIn } from './files.ts';
import { type Layout, type Manifest, layoutOf, readManifest } from './manifest.ts';
import { type FoundSkill, skillsIn } from './skills.ts';
import {
  type Clean,
  type ImportSource,
  type Skipped,
  type TrustItem,
  type TrustReport,
  type Unsupported,
  isObject,
  line,
  pathLine,
} from './types.ts';

/** Never unpacked, however deep they lie. */
const ARCHIVE = /\.(?:zip|tar|tgz|tbz2?|txz|gz|bz2|xz|zst|7z|rar|jar|skill|plugin|mcpb|dxt|dmg|pkg|xip)$/i;
const PROGRAMS = new Set([
  ...['.sh', '.bash', '.zsh', '.fish', '.command', '.py', '.js', '.mjs', '.cjs', '.ts', '.mts', '.rb', '.pl'],
  ...['.php', '.lua', '.applescript', '.scpt', '.exe', '.dll', '.dylib', '.so', '.node', '.wasm', '.bat'],
  ...['.cmd', '.ps1', '.swift', '.go', '.workflow', '.bin'],
]);
/** What else a manifest can name that other programs would start or load. */
const OTHER_KEYS = ['lspServers', 'monitors', 'outputStyles', 'statusLine', 'channels', 'rules'];
/** The report goes to every device, so a list of thousands of files is cut, and says so. */
const MOST_LISTED = 300;

const MAX_NAME = 60;
const NOT_YET = 'Not yet: it runs only once Xinu Bot has containers.';

/** All that a copy holds, and what may become of it. Its files are read; none is run, and of a hook only the name is told. */
export async function inspect(o: {
  root: string;
  id: string;
  digest: string;
  files: readonly PinnedFile[];
  source: ImportSource;
  /** What `nameIn` gave. */
  name: string;
  /** What was not copied. */
  left: readonly string[];
  clean: Clean;
}): Promise<{ report: TrustReport; found: FoundSkill[]; hooks: ReadonlySet<string> }> {
  const { root, id, digest, files, clean } = o;
  const paths = files.map((f) => f.path);
  const manifest = await readManifest(root, (p) => paths.includes(p));
  const layout = layoutOf(paths, manifest);
  const { found, skipped } = await skillsIn(root, id, paths, layout);
  const servers = await serversOf(root, layout, clean);
  const hooks = new Set(layout.hooks);
  const shown = (s: Skipped): Skipped => ({ path: pathLine(clean, s.path), reason: line(clean, s.reason) });
  const { said } = manifest;
  const { version, description, author, homepage, repository, license } = said;
  const texts = {
    version: line(clean, version, 40),
    description: line(clean, description),
    author: line(clean, isObject(author) ? author['name'] : author, 80),
    homepage: line(clean, homepage ?? repository),
    license: line(clean, license, 40),
  };
  const variables = variablesOf(said, clean);
  const inSkills = new Set(found.flatMap((f) => f.paths));
  return {
    found,
    hooks,
    report: {
      ...{ id, name: o.name },
      ...Object.fromEntries(Object.entries(texts).filter(([, text]) => text !== '')),
      ...{ source: o.source, digest, files: files.length },
      items: [
        ...found.map((f) => skillItem(f, clean)),
        ...found.flatMap((f) => scriptItems(f, files, clean)),
        ...servers.items,
      ],
      unsupported: cut(
        await unsupportedIn(root, { files, manifest, layout, found, inSkills, clean }),
        (n) => ({ kind: 'other', path: `and ${n} more` }),
      ),
      skipped: cut(
        [
          ...[...layout.skipped, ...skipped, ...servers.skipped].map(shown),
          ...o.left.map((path) => shown({ path, reason: 'left out: no plug-in needs it' })),
          ...paths
            .filter((p) => ARCHIVE.test(p))
            .map((path) => shown({ path, reason: 'an archive in it is not unpacked' })),
        ],
        (n) => ({ path: `and ${n} more`, reason: '' }),
      ),
      ...(variables === null ? {} : { variables }),
    },
  };
}

const cut = <T>(all: T[], rest: (n: number) => T): T[] =>
  all.length <= MOST_LISTED ? all : [...all.slice(0, MOST_LISTED), rest(all.length - MOST_LISTED)];

/** The name in the manifest, else that of the one skill that the folder is, else that of the folder. */
export async function nameIn(
  root: string,
  has: (path: string) => boolean,
  o: { folder: string; clean: Clean },
): Promise<string> {
  const { said } = await readManifest(root, has);
  const named = line(o.clean, said['name'], MAX_NAME);
  if (named !== '') return named;
  const skill = has(SKILL_FILE) ? skillNameIn(await textIn(root, SKILL_FILE)) : null;
  return line(o.clean, skill, MAX_NAME) || line(o.clean, o.folder, MAX_NAME) || 'plug-in';
}
function skillNameIn(text: string): string | null {
  try {
    return readSkill(text).name;
  } catch (e) {
    if (e instanceof XinuError) return null; // the report says what is wrong with it
    throw e;
  }
}

function skillItem({ skill, description, isCommand }: FoundSkill, clean: Clean): TrustItem {
  const { name, key, digest, files, scripts, hidden } = skill;
  const more = scripts.length === 0 ? '' : ' Its programs stay off.';
  return {
    ...{ id: `skill:${name}`, kind: 'skill', state: 'can_enable', name, key, digest, files },
    ...{ scripts: scripts.length, hidden: { ...hidden }, description: line(clean, description) },
    text: isCommand
      ? `A command that you start yourself, with /${name}.`
      : `A written way to do a task. A bot reads it as the words of somebody else.${more}`,
    ...(isCommand ? { command: true } : {}),
  };
}

function scriptItems({ skill, at }: FoundSkill, files: readonly PinnedFile[], clean: Clean): TrustItem[] {
  const own = new Set(skill.scripts.map((s) => (at === '' ? s : `${at}/${s}`)));
  return files
    .filter((f) => own.has(f.path))
    .map(({ path, sha256 }) => ({
      ...{ id: `script:${sha256.slice(0, 12)}:${pathLine(clean, path)}`, kind: 'script' },
      ...{ state: 'needs_container', path: pathLine(clean, path), sha256 },
      text: `A program of the skill ${skill.name}. ${NOT_YET}`,
    }));
}

async function serversOf(
  root: string,
  layout: Layout,
  clean: Clean,
): Promise<{ items: TrustItem[]; skipped: Skipped[] }> {
  const items: TrustItem[] = [];
  const skipped: Skipped[] = [];
  for (const at of layout.servers) {
    const where = typeof at === 'string' ? at : 'mcpServers';
    let given: unknown;
    try {
      given = typeof at === 'string' ? await jsonIn(root, at) : at;
    } catch (e) {
      if (!(e instanceof XinuError)) throw e;
      skipped.push({ path: where, reason: e.message });
      continue;
    }
    const all = isObject(given) && isObject(given['mcpServers']) ? given['mcpServers'] : given;
    for (const [name, server] of Object.entries(isObject(all) ? all : {}).slice(0, MOST_LISTED)) {
      const item = isObject(server) ? serverItem(name, server, clean) : null;
      if (item === null) skipped.push({ path: `${where}: ${name}`, reason: 'this is no server' });
      else items.push(item);
    }
  }
  return { items, skipped };
}
const texts = (v: Json | undefined): string[] =>
  Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
const namesIn = (v: Json | undefined): string[] => (isObject(v) ? Object.keys(v) : []);

function serverItem(given: string, s: JsonObject, clean: Clean): TrustItem | null {
  const name = line(clean, given, 60);
  const { command, url } = s;
  if (typeof command === 'string') {
    const sandbox = isObject(s['sandbox']) ? s['sandbox'] : {};
    return {
      ...{ id: `local_server:${name}`, kind: 'local_server', state: 'needs_container', name },
      commandLine: [command, ...texts(s['args'])].slice(0, 50).map((x) => line(clean, x)),
      hosts: texts(sandbox['networkHosts']).map((x) => line(clean, x)),
      paths: [...texts(sandbox['readPaths']), ...texts(sandbox['writePaths'])].map((x) => line(clean, x)),
      // Only the names: what stands behind them is not told and not kept.
      secrets: [...namesIn(s['env']), ...texts(s['envSecretKeys'])].map((x) => line(clean, x, 80)),
      text: `A program of its own with tools for the bots. ${NOT_YET}`,
    };
  }
  if (typeof url !== 'string' || !URL.canParse(url)) return null;
  const { origin, protocol } = new URL(url);
  if (protocol !== 'https:' && protocol !== 'http:') return null;
  return {
    ...{ id: `remote_server:${name}`, kind: 'remote_server', state: 'by_address', name },
    origin: line(clean, origin),
    secrets: [...namesIn(s['headers']), ...texts(s['headerSecretKeys'])].map((x) => line(clean, x, 80)),
    text: 'A server on the web with tools for the bots. The plug-in does not connect it: add its address under Connections.',
  };
}

async function unsupportedIn(
  root: string,
  o: {
    files: readonly PinnedFile[];
    manifest: Manifest;
    layout: Layout;
    found: readonly FoundSkill[];
    inSkills: ReadonlySet<string>;
    clean: Clean;
  },
): Promise<Unsupported[]> {
  const { files, manifest, layout, found, inSkills, clean } = o;
  const hooks = new Set([
    ...layout.hooks,
    ...found.flatMap((f) => (f.hasHooks ? f.paths.filter((p) => p.endsWith('.md')).slice(0, 1) : [])),
  ]);
  const agents = new Set(layout.agents);
  const programs: string[] = [];
  for (const { path, runs, bytes } of files) {
    if (hooks.has(path) || agents.has(path) || inSkills.has(path) || ARCHIVE.test(path)) continue;
    if (runs || PROGRAMS.has(extname(path).toLowerCase()) || (await saysHowToRun(root, path, bytes)))
      programs.push(path);
  }
  const others = OTHER_KEYS.filter((k) => manifest.said[k] !== undefined);
  const as = (kind: Unsupported['kind'], paths: Iterable<string>): Unsupported[] =>
    [...paths].map((path) => ({ kind, path: pathLine(clean, path) }));
  return [
    ...as('hook', hooks),
    ...as('agent', agents),
    ...as('program', programs),
    ...as(
      'other',
      others.map((k) => `${manifest.path ?? ''}: ${k}`),
    ),
  ];
}
/** `#!` */
async function saysHowToRun(root: string, path: string, bytes: number): Promise<boolean> {
  if (bytes < 2 || extname(path) !== '') return false;
  const [a, b] = await bytesIn(root, path, bytes);
  return a === 0x23 && b === 0x21;
}

/** What it asks the owner to fill in: names, and what each is for. Nothing asks for them yet. */
function variablesOf(said: JsonObject, clean: Clean): JsonObject | null {
  const given = said['variables'] ?? said['userConfig'];
  if (!isObject(given)) return null;
  const all = Object.entries(given).slice(0, 50);
  return Object.fromEntries(
    all.map(([name, v]) => [line(clean, name, 80), line(clean, isObject(v) ? v['description'] : v)]),
  );
}
