import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Prefix } from '../../prompt/types.ts';
import { rootOf } from '../../skills/copy.ts';
import { readIndex } from '../../skills/index-text.ts';
import type { BlobStore } from '../../store/index.ts';
import { type StoredCall, heldBy, readBlob } from '../../tools/stored.ts';
import type { Reader } from '../types.ts';
import { blobRef, filesOfRuns, searchFolder } from './files.ts';
import type { Digest } from './rows.ts';
import { type Finder, finderOf } from './texts.ts';

/** What goes out of `home/`, as a chat that has nothing to do with it may have it all the same. */
export interface Copied {
  /** Lines and values. */
  texts: string[];
  /** The skills that lose something. `bot`: null for one that all bots have. */
  skills: { bot: string | null; name: string; whole: boolean }[];
}
type Skill = Copied['skills'][number];

const nameOf = (s: Skill): string => `${s.bot === null ? 'shared' : 'bot'}:${s.name}`;
const isOf = (s: Skill, bot: string): boolean => s.bot === null || s.bot === bot;
const loads = (s: Skill, text: string): boolean =>
  new RegExp(`(?<![\\w-])${nameOf(s)}(?![\\w-])`, 'u').test(text);

/**
 * The copies of it: what a run loaded or read, the files that lie in its folder, and the openings of sessions, which
 * name every skill and hold the texts of the bot. A step among them says from when on a chat had it, so what a model
 * wrote there afterwards goes as well.
 */
export async function copiesOf(
  o: {
    read: <T>(fn: (r: Reader) => T) => T;
    blobs: Pick<BlobStore, 'open'>;
    root: string;
    digest: Digest;
  },
  gone: Copied,
): Promise<string[]> {
  if (gone.texts.length === 0 && gone.skills.length === 0) return [];
  const { read, digest } = o;
  const find = finderOf(gone.texts);
  const textOf = async (sha256: string): Promise<string> =>
    Buffer.from(await readBlob(o.blobs, sha256).catch(() => new Uint8Array())).toString('utf8');

  const refs: string[] = [];
  const steps = read((r) =>
    r
      .prepare(
        `SELECT s.id, s.tool, s.result_blob, r.bot FROM steps s JOIN runs r ON r.id = s.run_id
         WHERE s.tool IN ('skill', 'skill_admin', 'bot_admin') AND s.result_blob IS NOT NULL`,
      )
      .all(),
  );
  for (const s of steps) {
    const sha256 = String(s['result_blob']);
    const text = await textOf(sha256);
    if (text === '') continue;
    const beside = await Promise.all(heldBy(JSON.parse(text) as StoredCall).map(textOf));
    const holds = [text, ...beside].some((x) => find(x) !== null);
    const mine = gone.skills.filter((x) => isOf(x, String(s['bot'])) && loads(x, text));
    // Two skills can say the same, so of one that was loaded it is its name that counts.
    const isCopy = s['tool'] === 'skill' ? mine.some((x) => x.whole || holds) : holds;
    if (isCopy) refs.push(String(s['id']), blobRef(digest, sha256));
  }
  const openings = read((r) =>
    r
      .prepare('SELECT DISTINCT prefix_blob FROM sessions')
      .all()
      .map((x) => String(x['prefix_blob'])),
  );
  for (const sha256 of openings) {
    const text = await textOf(sha256);
    if (text !== '' && (find(text) !== null || names(text, gone.skills))) refs.push(blobRef(digest, sha256));
  }
  return [...refs, ...(await filesOf(o, gone.skills, find))];
}

function names(prefix: string, skills: readonly Skill[]): boolean {
  const { system } = JSON.parse(prefix) as Prefix;
  const index = readIndex(system.map((s) => s.text).join('\n\n'));
  return skills.some((s) => s.whole && index.names.has(s.name));
}

/** The copies of skills in the folders of runs, each with all its files. */
async function filesOf(
  { read, root, digest }: Pick<Parameters<typeof copiesOf>[0], 'read' | 'root' | 'digest'>,
  skills: readonly Skill[],
  find: Finder,
): Promise<string[]> {
  const all = join(root, 'workspaces');
  if (skills.length === 0 || !existsSync(all)) return [];
  const runs = read((r) =>
    r
      .prepare('SELECT id, bot FROM runs WHERE id IN (SELECT value FROM json_each(?))')
      .all([JSON.stringify(readdirSync(all))]),
  );
  const refs: string[] = [];
  for (const run of runs)
    for (const s of skills) {
      const [id, below] = [String(run['id']), join('files', rootOf(nameOf(s)))];
      if (!isOf(s, String(run['bot'])) || !existsSync(join(all, id, below))) continue;
      const place = { name: join('workspaces', id, below), jobs: true } as const;
      // One that cannot be opened is named by the search of the folders.
      const told = { closed: () => undefined };
      if (s.whole || (await searchFolder(root, place, find, digest, told)).length > 0)
        refs.push(...filesOfRuns(root, [id], digest, below));
    }
  return refs;
}
