import { WORK } from '../../desk/work-open.ts';
import type { ExtensionDifference, Json } from '@xinu/proto';
import { diffOf } from '../../bots/git/lines.ts';
import { visible } from '../../policy/odd-characters.ts';
import type { PinnedFile } from '../pinned-copy.ts';
import { bytesIn, plainText } from './files.ts';
import type { GitAt } from './git/address.ts';
import { type Clean, type ImportSource, type TrustReport, pathLine } from './types.ts';
import { outsideName } from '../../policy/outside-name.ts';

const [MOST_OF_ONE, MOST_OF_ALL] = [100_000, 400_000];

export interface Version {
  root: string;
  files: readonly PinnedFile[];
  /** Files that nobody reads: they are named here by their digest. */
  hooks: ReadonlySet<string>;
}

/**
 * What another version changes in the files. `changes`: each file. `whole`: the lines themselves, each set in, so
 * that none of them can pass for a line of ours, and with every character that nobody would see written out.
 */
export async function changesOf(
  before: Version,
  after: Version,
  clean: Clean,
): Promise<{ changes: ExtensionDifference[]; whole: string }> {
  const [was, is] = [before, after].map((v) => new Map(v.files.map((f) => [f.path, f])));
  const paths = [...new Set([...(was?.keys() ?? []), ...(is?.keys() ?? [])])].sort();
  const changes: ExtensionDifference[] = [];
  const whole: string[] = [];
  let left = MOST_OF_ALL;
  for (const path of paths) {
    const [a, b] = [was?.get(path), is?.get(path)];
    if (a?.sha256 === b?.sha256) continue;
    const what = a === undefined ? 'new' : b === undefined ? 'gone' : 'changed';
    const named = { what, path: pathLine(clean, path) } as const;
    changes.push(named);
    const head = `${what}: ${named.path}`;
    const size = (a?.bytes ?? 0) + (b?.bytes ?? 0);
    const isRead = !before.hooks.has(path) && !after.hooks.has(path);
    const texts =
      isRead && size <= Math.min(MOST_OF_ONE, left)
        ? [await textOf(before.root, a), await textOf(after.root, b)]
        : [undefined];
    if (texts.includes(undefined)) {
      whole.push(
        `  ${head} (not shown here: ${b === undefined ? 'it is gone' : `its digest is ${b.sha256}`})`,
      );
      continue;
    }
    left -= size;
    const [old = null, now = null] = texts;
    const lines = diffOf('file', old, now).trimEnd().split('\n').slice(2);
    whole.push(`  ${head}`, ...lines.map((l) => `    ${visible(l.replaceAll('\t', '    '))}`));
  }
  return { changes, whole: clean(whole.join('\n')) };
}
/** Undefined: it is no text. Null: it is not there. */
async function textOf(root: string, f: PinnedFile | undefined): Promise<string | null | undefined> {
  return f === undefined ? null : (plainText(await bytesIn(root, f.path, MOST_OF_ONE)) ?? undefined);
}

const FROM: Readonly<Record<ImportSource['kind'], string>> = {
  folder: 'From a folder of yours.',
  archive: 'From an archive that you chose.',
  catalogue: 'From a catalogue that you chose.',
  git: 'From a repository on the web.',
  previous: 'The version that was installed before; its copy is still here.',
};

/** One of several in a line, so that nobody takes a space or a comma in it for the end of it. */
const quoted = (x: string): string => (/^[\w@%+=:./*~$<>-]+$/.test(x) ? x : JSON.stringify(x));
const said = (v: Json | undefined): string => (typeof v === 'string' ? v : '');

/** Where it was fetched from. The commit pins every byte; the name that it was asked for by can mean another one tomorrow. */
const placeOf = ({ url, commit, version, subdir }: GitAt): string =>
  [
    `${url}, commit ${commit}`,
    ...(version === undefined ? [] : [`which was called ${version} when it was fetched`]),
    ...(subdir === undefined ? [] : [`the folder ${quoted(subdir)}`]),
  ].join(', ');
const READ: Readonly<Record<string, string>> = {
  mail: 'in a mail',
  event: 'in an entry of a calendar',
  slack: 'in a message in Slack',
  telegram: 'in a message in Telegram',
  message: 'in a text that you pasted or passed on',
  file: 'in a file',
};
/**
 * Who named the link, for the sheet. `from`: as the record of addresses says it, `near` for a page beside one that the
 * owner named, and null when nothing that was read held it. `bot`: its name.
 */
export function linkWords(from: string | null, bot: string): string {
  if (from === 'owner') return 'You named this link.';
  if (from === 'near') return `You named another page there, and ${bot} chose this link.`;
  if (from === null)
    return `You did not name this link. ${bot} did, and nothing that it has read here holds it.`;
  const where =
    from === 'search'
      ? 'in a search of the web'
      : /^https?:/.test(from)
        ? `on ${from}`
        : (READ[from.split(':', 1)[0] ?? ''] ?? 'in something that it has read');
  return `${bot} found this link ${where}. You did not name it.`;
}

/**
 * What the owner signs to have a plug-in installed. All words of its author stand behind a mark of ours. `named`: who named
 * its link, when a bot brought it.
 */
export function installText(
  r: TrustReport,
  why: 'install' | 'update' | 'back' | 'again',
  whole: string,
  named = '',
): string {
  const name = outsideName(r.name);
  const title = {
    install: `Install the plug-in "${name}"`,
    update: `Update the plug-in "${name}"`,
    back: `Go back to the version before of the plug-in "${name}"`,
    again: `Install the plug-in "${name}" again, whose files on this Mac had changed`,
  }[why];
  const list = (head: string, all: readonly string[]): string[] =>
    all.length === 0 ? [] : ['', head, ...all.map((x) => `  - ${x}`)];
  const asks = (what: string, all: readonly string[]): string =>
    all.length === 0 ? '' : `\n      ${what}: ${all.map(quoted).join(', ')}`;
  const of = (kind: string): string[] =>
    r.items.flatMap((i) => {
      if (i.kind !== kind) return [];
      if (i.kind === 'script') return [`${i.path} (${i.sha256})`];
      if (i.kind === 'local_server')
        return [
          [
            `${i.name}: ${i.commandLine.map(quoted).join(' ')}`,
            asks('wants to reach', i.hosts),
            asks('wants to read', i.readPaths),
            asks('wants to write', i.writePaths),
            asks('sets or wants the variables', i.secrets),
            asks('also names, which nobody here reads', i.more),
          ].join(''),
        ];
      if (i.kind === 'remote_server')
        return [
          `${i.name}: ${i.origin}${asks('wants the headers', i.secrets)}${asks('also names, which nobody here reads', i.more)}`,
        ];
      return [`${i.name}${i.command === true ? ', which only you start' : ''}: ${i.description}`];
    });
  return [
    title,
    `Its name here: ${r.id}`,
    `Its digest: ${r.digest}`,
    ...(named === '' ? [] : [named]),
    ...(r.version === undefined ? [] : [`Its version, as it says: ${r.version}`]),
    ...(r.author === undefined ? [] : [`Its author, as it says: ${r.author}`]),
    FROM[r.source.kind],
    ...(r.git === undefined ? [] : [`Its repository: ${placeOf(r.git)}`]),
    ...(r.previous === undefined || (r.git === undefined && r.previous.git === undefined)
      ? []
      : [
          `The version that is installed came from: ${r.previous.git === undefined ? 'no repository' : placeOf(r.previous.git)}`,
        ]),
    `${r.files} files. Nothing in it has run, and this turns nothing on.`,
    ...(why === 'update' || why === 'back'
      ? ['Skills that are the same as before stay as they are. New and changed ones are off.']
      : []),
    ...list('Skills that you can turn on afterwards:', of('skill')),
    ...list(
      WORK.open
        ? "Programs of its skills. They run in the bot's own Mac alone, once you turn the skill on:"
        : 'Programs of its skills. They do not run before the bot has a Mac of its own:',
      of('script'),
    ),
    ...list(
      WORK.open
        ? "Programs with tools. Each runs in the bot's own Mac alone, once you add its tools by a signature of its own:"
        : 'Programs with tools. They do not run yet:',
      of('local_server'),
    ),
    ...list('Servers on the web. This connects none of them:', of('remote_server')),
    ...list(
      'Values that you would fill in. Nothing asks for them yet:',
      Object.entries(r.variables ?? {}).map(([name, what]) => `${name}: ${said(what)}`),
    ),
    ...list(
      'Not supported. It will never run:',
      r.unsupported.map((u) => `${u.kind}: ${u.path}`),
    ),
    ...list(
      'Left out:',
      r.skipped.map((s) => (s.reason === '' ? s.path : `${s.path}: ${s.reason}`)),
    ),
    ...(whole === '' ? [] : ['', 'What changes in its files:', whole]),
    '',
  ].join('\n');
}
