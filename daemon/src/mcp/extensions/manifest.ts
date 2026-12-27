import type { Json, JsonObject } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { jsonIn } from './files.ts';
import { type Skipped, isObject } from './types.ts';

/** The first that is there counts, and no other is read. */
export const MANIFESTS = ['plugin.json', '.claude-plugin/plugin.json', '.cursor-plugin/plugin.json'];

export interface Manifest {
  /** Null: there is none, so the folders have their usual names. */
  path: string | null;
  said: JsonObject;
}
export async function readManifest(root: string, has: (path: string) => boolean): Promise<Manifest> {
  const path = MANIFESTS.find(has);
  if (path === undefined) return { path: null, said: {} };
  const said = await jsonIn(root, path);
  if (!isObject(said)) throw new XinuError('invalid_argument', `${path} is no manifest`, { path });
  return { path, said };
}

/** Where the parts of a plug-in are. All are paths from its top. */
export interface Layout {
  /** Folders with a `SKILL.md`. The empty one is the plug-in itself. */
  skills: string[];
  commands: string[];
  /** A file with servers, or the servers themselves, as the manifest has them. */
  servers: (string | JsonObject)[];
  hooks: string[];
  agents: string[];
  /** What a manifest names and is not there, or leads out of the plug-in. */
  skipped: Skipped[];
}

/** Also the files of other programs that name commands to run on an event. */
const HOOK =
  /(?:^|\/)hooks(?:\/|\.json$)|(?:^|\/)\.(?:claude|cursor)\/(?:settings(?:\.local)?|hooks)\.json$/i;
const SKILL = /(?:^|\/)SKILL\.md$/;

export function layoutOf(paths: readonly string[], { path: manifest, said }: Manifest): Layout {
  const all = new Set(paths);
  const skipped: Skipped[] = [];
  const named = (key: string, usual: string[]): string[] => {
    const given = said[key];
    if (given === undefined) return usual;
    return (Array.isArray(given) ? given : [given]).flatMap((v: Json) => {
      const at = typeof v === 'string' ? insideOf(v) : null;
      const isThere = at !== null && (at === '' || all.has(at) || paths.some((p) => p.startsWith(`${at}/`)));
      if (isThere) return [at];
      const what = typeof v === 'string' ? v : key;
      skipped.push({ path: what, reason: `${key} of the manifest names nothing that is in the plug-in` });
      return [];
    });
  };
  const below = (at: string): string => (at === '' ? '' : `${at}/`);

  const folders = paths.filter((p) => SKILL.test(p)).map((p) => p.slice(0, -'/SKILL.md'.length));
  const skills = named('skills', ['skills']).flatMap((at) =>
    all.has(`${below(at)}SKILL.md`)
      ? [at]
      : folders.filter((f) => f.startsWith(below(at)) && !f.slice(below(at).length).includes('/')),
  );
  // A folder that is one skill by itself.
  if (skills.length === 0 && all.has('SKILL.md')) skills.push('');
  /** The innermost skill around a file. */
  const skillOf = (p: string): string | undefined =>
    skills.filter((at) => at !== '' && p.startsWith(`${at}/`)).sort((a, b) => b.length - a.length)[0];

  const hooked = said['hooks'];
  // Those that stand in the manifest itself name no path.
  const isInline = manifest !== null && isObject(hooked);
  const hooks = new Set([
    ...(isInline ? [manifest] : named('hooks', []).filter((at) => at !== '')).flatMap((at) =>
      paths.filter((p) => p === at || p.startsWith(`${at}/`)),
    ),
    // Also one in a skill. What counts there is the way from the top of the skill, which can itself be called `hooks`.
    ...paths.filter((p) => HOOK.test(p.slice(below(skillOf(p) ?? '').length))),
  ]);
  const mds = (at: string): string[] =>
    all.has(at) ? [at] : paths.filter((p) => p.startsWith(below(at)) && /\.md$/i.test(p));
  const commands = named('commands', ['commands']).flatMap(mds);
  const given = said['mcpServers'];
  const servers = isObject(given) ? [given] : named('mcpServers', all.has('.mcp.json') ? ['.mcp.json'] : []);
  for (const at of servers)
    if (typeof at === 'string' && hooks.has(at))
      skipped.push({ path: at, reason: 'a hook, which nobody reads' });
  return {
    skills: [...new Set(skills)],
    commands: [...new Set(commands)].filter((p) => !hooks.has(p) && skillOf(p) === undefined),
    servers: servers.filter((at) => typeof at !== 'string' || !hooks.has(at)),
    ...{ hooks: [...hooks], agents: paths.filter((p) => p.startsWith('agents/')) },
    skipped,
  };
}

/** Whether the manifest calls this file a hook. */
export const isNamedHook = ({ said }: Manifest, path: string): boolean =>
  [said['hooks']].flat().some((v) => typeof v === 'string' && insideOf(v) === path);

/** A path from the top of the plug-in, or null for one that leads anywhere else. */
export function insideOf(given: string): string | null {
  const path = given.replace(/^(?:\.\/)+/, '').replace(/\/+$/, '');
  if (path === '' || path === '.') return '';
  if (path.startsWith('/') || /[\\\p{Cc}]/u.test(path)) return null;
  return path.split('/').some((p) => p === '..' || p === '.' || p === '') ? null : path;
}
