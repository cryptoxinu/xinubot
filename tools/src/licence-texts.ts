import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const TEXT = /^(licen[sc]e|copying|notice)/i;
/** A package that brings no text of its own, and one it needs, of the same repository and licence, that does. */
const SAME_AS: Readonly<Record<string, string>> = {
  '@ai-sdk/provider-utils': '@ai-sdk/provider',
  '@sigstore/verify': '@sigstore/bundle',
};

/** The folder of the installed package that a file belongs to; null for a file of ours. */
function packageOf(file: string): string | null {
  const mark = '/node_modules/';
  const at = file.lastIndexOf(mark);
  if (at < 0) return null;
  const [first = '', second = ''] = file.slice(at + mark.length).split('/');
  return join(file.slice(0, at + mark.length), first.startsWith('@') ? `${first}/${second}` : first);
}

function textOf(folder: string): string | null {
  const names = readdirSync(folder).filter((n) => TEXT.test(n));
  return names.length === 0
    ? null
    : names.map((n) => readFileSync(join(folder, n), 'utf8').trim()).join('\n\n');
}

/**
 * The licence text of every package that these files come from, once each, as one page. The licences ask for their text
 * beside each copy, so a package without one stops the build.
 */
export function licenceTexts(files: readonly string[]): string {
  const found = new Map<string, string>();
  for (const file of files) {
    const folder = packageOf(resolve(file));
    if (folder === null || !existsSync(join(folder, 'package.json'))) continue;
    const { name, version } = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')) as {
      name: string;
      version: string;
    };
    const id = `${name}@${version}`;
    if (found.has(id)) continue;
    const other = SAME_AS[name];
    const modules = name.startsWith('@') ? dirname(dirname(folder)) : dirname(folder);
    const text = textOf(folder) ?? (other === undefined ? null : textOf(join(modules, other)));
    if (text === null) throw new Error(`${id} has no licence text to put beside the program`);
    found.set(id, text);
  }
  const line = '-'.repeat(80);
  return [...found]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([id, text]) => `${id}\n${line}\n\n${text}\n`)
    .join(`\n${line}\n`);
}
