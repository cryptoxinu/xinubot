import { extname } from 'node:path';
import type { Json, JsonObject } from '@xinu/proto';
import { WORK } from '../../desk/work-open.ts';
import { XinuError } from '../../errors.ts';
import { SKILL_FILE, readSkill } from '../../skills/folder.ts';
import type { PinnedFile } from '../pinned-copy.ts';
import { bytesIn, jsonIn, textIn } from './files.ts';
import type { GitAt } from './git/address.ts';
import { type Layout, type Manifest, isNamedHook, layoutOf, readManifest } from './manifest.ts';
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
  told,
} from './types.ts';
import { outsideName } from '../../policy/outside-name.ts';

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
/**
 * What a plug-in asks for is told whole or refused: so many servers, so much for each kind of thing that one asks for, and
 * so many characters of it all.
 */
const [MOST_SERVERS, MOST_ASKED, MOST_TOLD] = [300, 200, 400_000];

const MAX_NAME = 60;
const NOT_YET = 'Not yet: it runs only once the bot has a Mac of its own.';
/** Of a server in a plug-in. */
export const serverText = (): string =>
  `A program of its own with tools for the bots. ${WORK.open ? "It runs in the bot's own Mac alone, once you add its tools." : NOT_YET}`;
const RUNS_THERE = "It runs in the bot's own Mac alone, once you turn the skill on.";

/** All that a copy holds, and what may become of it. Its files are read; none is run, and of a hook only the name is told. */
export async function inspect(o: {
  root: string;
  id: string;
  digest: string;
  files: readonly PinnedFile[];
  source: ImportSource;
  git: GitAt | null;
  /** What `nameIn` gave. */
  name: string;
  /** What was not copied. */
  left: readonly string[];
  /** What its repository only names. */
  notes: readonly Skipped[];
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
      ...(o.git === null ? {} : { git: o.git }),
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
          ...[...o.notes, ...servers.skipped, ...layout.skipped, ...skipped].map(shown),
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
  const manifest = await readManifest(root, has);
  const named = line(o.clean, manifest.said['name'], MAX_NAME);
  if (named !== '') return named;
  const skill =
    has(SKILL_FILE) && !isNamedHook(manifest, SKILL_FILE)
      ? skillNameIn(await textIn(root, SKILL_FILE))
      : null;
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
  const more =
    scripts.length === 0
      ? ''
      : WORK.open
        ? " Its programs run in the bot's own Mac alone."
        : ' Its programs stay off.';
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
      text: `A program of the skill ${outsideName(skill.name)}. ${WORK.open ? RUNS_THERE : NOT_YET}`,
    }));
}

async function serversOf(
  root: string,
  layout: Layout,
  clean: Clean,
): Promise<{ items: TrustItem[]; skipped: Skipped[] }> {
  const items: TrustItem[] = [];
  const { servers, skipped } = await serversIn(root, layout);
  for (const { where, name, given } of servers)
    try {
      const item = serverItem(name, given, clean);
      if (items.some((i) => i.id === item.id))
        throw new XinuError('invalid_argument', 'another server in it has the same name');
      items.push(item);
    } catch (e) {
      if (!(e instanceof XinuError)) throw e;
      skipped.push({ path: `${where}: ${name}`, reason: e.message });
    }
  if (JSON.stringify(items).length > MOST_TOLD)
    throw new XinuError('invalid_argument', 'its servers ask for more than can be shown');
  return { items, skipped };
}
/** One server as its author has set it up. `where`: the file, or the part of the manifest. */
interface GivenServer {
  where: string;
  name: string;
  given: Json;
}
/** All servers that a plug-in names, as they stand there. */
async function serversIn(
  root: string,
  layout: Layout,
): Promise<{ servers: GivenServer[]; skipped: Skipped[] }> {
  const servers: GivenServer[] = [];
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
    const all = isObject(given) && given['mcpServers'] !== undefined ? given['mcpServers'] : given;
    if (!isObject(all)) {
      skipped.push({ path: where, reason: 'this is no list of servers by name' });
      continue;
    }
    servers.push(...Object.entries(all).map(([name, server]) => ({ where, name, given: server })));
    if (servers.length > MOST_SERVERS)
      throw new XinuError('invalid_argument', `it brings more than ${MOST_SERVERS} servers`);
  }
  return { servers, skipped };
}
/** The set-up of the local server that is shown by this name. The first of a name is the one that is shown. */
export async function localServerIn(
  root: string,
  paths: readonly string[],
  name: string,
  clean: Clean,
): Promise<JsonObject | null> {
  const layout = layoutOf(paths, await readManifest(root, (p) => paths.includes(p)));
  const { servers } = await serversIn(root, layout);
  for (const { name: said, given } of servers)
    try {
      const item = serverItem(said, given, clean);
      if (item.kind === 'local_server' && item.name === name && isObject(given)) return given;
    } catch (e) {
      // One that is not shown is none that could be meant.
      if (!(e instanceof XinuError)) throw e;
    }
  return null;
}
const wrong = (why: string): never => {
  throw new XinuError('invalid_argument', why);
};
/** Each text of a list, whole. One that is no text, or one too many, refuses what they belong to. */
function allOf(clean: Clean, v: Json | undefined, what: string): string[] {
  if (v === undefined) return [];
  if (!Array.isArray(v)) return wrong(`${what} is no list`);
  if (v.length > MOST_ASKED) return wrong(`${what} has more than ${MOST_ASKED} parts`);
  return v.map((x) => told(clean, x, what));
}
/** The names alone: what stands behind them is not told and not kept. */
function namesOf(clean: Clean, v: Json | undefined, more: Json | undefined, what: string): string[] {
  if (v !== undefined && !isObject(v)) return wrong(`${what} is no list by name`);
  return [...new Set([...allOf(clean, Object.keys(v ?? {}), what), ...allOf(clean, more, what)])];
}
/** What the set-up of a server names beside what is told of it in words. */
const unread = (clean: Clean, o: JsonObject, known: readonly string[], before = ''): string[] =>
  allOf(
    clean,
    Object.keys(o).flatMap((k) => (known.includes(k) ? [] : [`${before}${k}`])),
    'its set-up',
  );
const OF_BOTH = ['type', 'name', 'description'];

function serverItem(given: string, s: Json, clean: Clean): TrustItem {
  if (!isObject(s)) return wrong('this is no server');
  const name = told(clean, given, 'its name');
  const { command, url, sandbox = {} } = s;
  if (command !== undefined && url !== undefined) return wrong('it names a program and an address');
  if (command !== undefined) {
    if (!isObject(sandbox)) return wrong('its sandbox is no list by name');
    return {
      ...{ id: `local_server:${name}`, kind: 'local_server', state: 'needs_container', name },
      commandLine: [told(clean, command, 'its command'), ...allOf(clean, s['args'], 'its command')],
      hosts: allOf(clean, sandbox['networkHosts'], 'the list of its hosts'),
      readPaths: allOf(clean, sandbox['readPaths'], 'the list of its folders'),
      writePaths: allOf(clean, sandbox['writePaths'], 'the list of its folders'),
      secrets: namesOf(clean, s['env'], s['envSecretKeys'], 'the list of its variables'),
      more: [
        ...unread(clean, s, [...OF_BOTH, 'command', 'args', 'env', 'envSecretKeys', 'sandbox']),
        ...unread(clean, sandbox, ['networkHosts', 'readPaths', 'writePaths'], 'sandbox.'),
      ],
      text: serverText(),
    };
  }
  if (typeof url !== 'string' || !URL.canParse(url)) return wrong('this is no server');
  const { origin, protocol } = new URL(url);
  if (protocol !== 'https:' && protocol !== 'http:') return wrong('its address is none on the web');
  return {
    ...{ id: `remote_server:${name}`, kind: 'remote_server', state: 'by_address', name },
    origin: told(clean, origin, 'its address'),
    secrets: namesOf(clean, s['headers'], s['headerSecretKeys'], 'the list of its headers'),
    more: unread(clean, s, [...OF_BOTH, 'url', 'headers', 'headerSecretKeys']),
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
  if (given === undefined) return null;
  if (!isObject(given)) return wrong('what it asks you to fill in is no list by name');
  const all = Object.entries(given);
  if (all.length > MOST_ASKED) return wrong(`it asks you to fill in more than ${MOST_ASKED} values`);
  return Object.fromEntries(
    all.map(([name, v]) => [
      told(clean, name, 'the name of a value to fill in'),
      line(clean, isObject(v) ? v['description'] : v),
    ]),
  );
}
