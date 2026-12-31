import type { ExtensionDifference, JsonObject } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { visible } from '../../policy/odd-characters.ts';
import type { Place } from '../config.ts';
import type { GitAt, GitWish } from './git/address.ts';

/** Where files of a plug-in come from. */
export type FileSource = { kind: 'folder'; place: Place } | { kind: 'archive'; blob: string };
/**
 * What the owner hands over. A catalogue without `entry` is only read out. `git`: a repository on the web, at a commit or at
 * a version that is looked up once. `previous`: the version before the one that is installed, whose copy is still here.
 */
export type ImportSource =
  | FileSource
  | { kind: 'catalogue'; in: FileSource; entry?: string }
  | ({ kind: 'git' } & GitWish)
  | { kind: 'previous'; id: string };

interface Item {
  id: string;
  /** One sentence for the owner. */
  text: string;
}
/** The lane that brings what runs code of somebody else. */
export const CONTAINERS = 'L60c';
/**
 * One thing that a plug-in brings. All are off. `needs_container`: it runs in the bot's own Mac alone (L60c). `by_address`: a server
 * on the web, which the owner adds under Connections, where its sign-in and its tools are asked for.
 */
export type TrustItem =
  | (Item & {
      kind: 'skill';
      state: 'can_enable';
      name: string;
      description: string;
      /** The key and the digest of the setting that turns it on. */
      key: string;
      digest: string;
      files: number;
      /** How many of its files are programs, which stay off. */
      scripts: number;
      /** Characters and comments in it that nobody sees on a screen. */
      hidden: { characters: number; comments: number };
      /** It was a command, so only the owner starts it, by its name. */
      command?: true;
    })
  | (Item & { kind: 'script'; state: 'needs_container'; path: string; sha256: string })
  | (Item & {
      kind: 'local_server';
      state: 'needs_container';
      name: string;
      commandLine: string[];
      hosts: string[];
      readPaths: string[];
      writePaths: string[];
      /** The names of the variables that it sets or wants to be given, never a value. */
      secrets: string[];
      /** What else its set-up names, which nobody here reads. */
      more: string[];
    })
  | (Item & {
      kind: 'remote_server';
      state: 'by_address';
      name: string;
      origin: string;
      /** The names of its headers. */
      secrets: string[];
      more: string[];
    });

export interface Unsupported {
  kind: 'hook' | 'agent' | 'program' | 'other';
  path: string;
}
export interface Skipped {
  path: string;
  reason: string;
}
/** What the owner reads before anything is installed. Every word of its author is one line, cut, and shown for what it is. */
export interface TrustReport {
  id: string;
  name: string;
  version?: string;
  description?: string;
  author?: string;
  homepage?: string;
  license?: string;
  source: ImportSource;
  /** The one commit that it was fetched from, also for an entry of a catalogue that names one. */
  git?: GitAt;
  digest: string;
  files: number;
  items: TrustItem[];
  /** Hooks come first. None of it will ever run. */
  unsupported: Unsupported[];
  skipped: Skipped[];
  variables?: JsonObject;
  /**
   * Against the version that is installed: each file that is another one, or no `changes` when its files are gone. The whole
   * change is what the owner signs.
   */
  previous?: { digest: string; changes?: ExtensionDifference[]; git?: GitAt };
  proposalId?: string;
}
/** A link that can mean more than one thing. Each is a source of the kind `git`, and whoever pasted it says which. */
export interface MeaningsReport {
  meanings: ({ kind: 'git' } & GitWish)[];
}
export interface CatalogueReport {
  catalogue: { name: string; entries: CatalogueEntry[] };
}
export interface CatalogueEntry {
  name: string;
  description: string;
  version?: string;
  /** `later`: from a place that this version does not fetch from. `not_pinned`: nobody could say what would come. */
  state: 'can_import' | 'later' | 'not_pinned';
  text: string;
  /** Of a catalogue on the web: what to import to get this entry. */
  source?: { kind: 'git' } & GitWish;
}

/** Another part of Xinu Bot is off or could not start. What needs it says so, and everything else goes on. */
export function notNow(needs: string): never {
  throw new XinuError(
    'unsupported',
    'Not available now: a part of Xinu Bot that this needs is off. The health page says which',
    { reason: 'part_off', needs },
  );
}

/** Takes out what must not be kept, such as a key. */
export type Clean = (text: string) => string;
export const MAX_WORDS = 200;
/** No more of a text is looked at. */
const MOST_READ = 20_000;
/**
 * Words of somebody else in one line: nothing in them begins a line of its own, and what nobody would see is written out.
 */
export function line(clean: Clean, v: unknown, max = MAX_WORDS): string {
  if (typeof v !== 'string') return '';
  const plain = clean(v.slice(0, MOST_READ).toWellFormed())
    .replace(/[\t\n\r ]+/g, ' ')
    .trim();
  const all = [...visible(plain)];
  return all.length <= max ? all.join('') : `${all.slice(0, max - 1).join('')}…`;
}
/** Longer than any host, path or argument that somebody reads before they sign it. */
const MOST_OF_A_RIGHT = 1000;
/**
 * Something that a part asks for, whole and as it stands there. One that is too long to be read is refused with all that
 * belongs to it, since the end that is cut off could be the one that matters.
 */
export function told(clean: Clean, v: unknown, what: string): string {
  if (typeof v !== 'string')
    throw new XinuError('invalid_argument', `${what} holds something that is no text`);
  const text = visible(clean(v.toWellFormed()));
  if (v.length > MOST_OF_A_RIGHT || text.length > MOST_OF_A_RIGHT)
    throw new XinuError('invalid_argument', `${what} is too long to be shown`);
  return text;
}
/** The same for a path, of which more is needed. */
export const pathLine = (clean: Clean, path: string): string => line(clean, path, 300);

export const isObject = (v: unknown): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
