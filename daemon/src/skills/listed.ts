import { XinuError } from '../errors.ts';
import { type Hidden, seen } from './hidden.ts';
import { type SkillText, SKILL_FILE, digestOf, plainLine, readSkill, scriptsIn } from './folder.ts';
import { type About, type ListedSkill, NONE, type SkillFiles, type SkillOrigin } from './types.ts';

export const MAX_SUMMARY = 100;

/** The line for a skill whose words are not ours: the words of its name, and nothing that its author wrote (R-115). */
export function lineFromName(name: string): string {
  const words = name.replaceAll('-', ' ');
  return plainLine(words.charAt(0).toUpperCase() + words.slice(1), MAX_SUMMARY);
}

/** Makes the entry of a skill out of its files. It throws for a folder that is none. */
export function listed(
  files: SkillFiles,
  o: {
    origin: SkillOrigin;
    /** `bot`, `shared`, `builtin` or the id of an extension. */
    source: string;
    key: string;
    folder?: string;
    trusted: boolean;
  },
): ListedSkill {
  const main = files.get(SKILL_FILE);
  const text = new TextDecoder().decode(main ?? new Uint8Array());
  const said = readSkill(text, o.folder);
  if (new Set([...files.keys()].map((path) => path.toLowerCase())).size < files.size)
    throw new XinuError('invalid_argument', 'two of its files differ only in their case');
  const { name, description, declaredTools, spaces, off, onlyByName } = said;
  const line = o.trusted ? description : lineFromName(name);
  return {
    ...{ name, qualifiedName: `${o.source}:${name}`, origin: o.origin, key: `${o.key}:${name}`, line },
    ...{ digest: digestOf(files), trusted: o.trusted, labels: { ...NONE, untrusted: !o.trusted } },
    ...{ scripts: scriptsIn(files), declaredTools, spaces, files: files.size, hidden: hiddenIn(files) },
    about: o.trusted
      ? { ...aboutOf(said, files), ...(isFixed(o.origin, files) ? { isFixed: true as const } : {}) }
      : { title: '', description: line, when: [], notFor: [], body: '' },
    ...(off ? { off } : {}),
    ...(onlyByName ? { onlyByName } : {}),
  };
}

/** What `skill_admin` refuses to change (`change.ts`): what is of no bot, and what the owner taught. */
const isFixed = (origin: SkillOrigin, files: SkillFiles): boolean =>
  (origin !== 'bot' && origin !== 'shared') || files.has('task.json');

/** Of every file that is a text. */
function hiddenIn(files: SkillFiles): Hidden {
  const all = [...files.values()].flatMap((data) => {
    try {
      return [seen(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(data)).hidden];
    } catch {
      return []; // a picture
    }
  });
  return {
    characters: all.reduce((n, h) => n + h.characters, 0),
    comments: all.reduce((n, h) => n + h.comments, 0),
  };
}

/** `task.json` beside it is L89a's. Of that file only the sentences for finding are read here, and none is needed. */
function aboutOf(said: SkillText, files: SkillFiles): About {
  const task = jsonIn(files.get('task.json'));
  const text = (v: unknown): string => (typeof v === 'string' ? v : '');
  const texts = (v: unknown): string[] =>
    (Array.isArray(v) ? v : [v]).map(text).filter((x) => x.trim() !== '');
  return {
    ...{ title: text(task['title']), description: said.description, body: said.body },
    when: [...said.when, ...texts(task['when'])],
    notFor: [...said.notFor, ...texts(task['notFor'])],
  };
}
function jsonIn(data: Uint8Array | undefined): Record<string, unknown> {
  if (data === undefined) return {};
  try {
    const v: unknown = JSON.parse(new TextDecoder().decode(data));
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? { ...v } : {};
  } catch {
    return {}; // the skill can be used without it
  }
}
