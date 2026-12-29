import type { Json, JsonObject, Labels } from '@xinu/proto';
import type { FileRecord } from '../../engine/workspace.ts';
import { XinuError } from '../../errors.ts';
import { plain } from '../identity.ts';
import type { Account, ConnectionReason } from '../types.ts';
import type { Line } from './line.ts';
import type { InBook, Step } from './steps.ts';
import type { NamedFile } from './which.ts';

/** What a search and a look tell of a file. Every text in it is one from outside. */
export interface CloudFile {
  fileId: string;
  name: string;
  mediaType: string;
  /** In bytes; 0 for a document that exists at the service alone. */
  size: number;
  /** It changes with what is in the file. */
  version: string;
  dates: { made: number; changed: number };
  /** Name and address, as far as the service says them; empty for a file of a shared drive. */
  owner: string;
  sharedBy?: string;
  /** A sheet that exists in the service's own form and not as a file. */
  nativeSheet: boolean;
  /** The folder in which it lies, where this account may know it. */
  folder?: string;
  /** It lies in the drive of an organisation at Microsoft. */
  isOfOrganisation?: true;
}
/** A new file. `name` is one that `beside` has found free. */
export interface NewFile {
  name: string;
  mediaType: string;
  bytes: Uint8Array;
}
/** What is known of whether Excel for the web changes workbooks of an account as it says. */
export type Proof = 'holds' | 'fails' | 'none';
export interface CloudQuery {
  /** What the service searches for, in names and in texts. All of them have to fit. */
  words: string[];
  /** Media types, or the beginning of one with its stroke, as `image/`. */
  kinds?: string[];
  /** When the file was changed: a day, or a moment with its zone. `to` belongs to it. */
  from?: string;
  to?: string;
  /** An address, or a piece of a name. */
  who?: string;
}
export type WhoCanOpen = 'only_owner' | 'shared' | 'unknown';
/**
 * Everybody who can open a file beside the owner, by the addresses that the service gives. `open`: one of them is no person
 * with an address, as a group, a whole company, a shared drive, or whoever has a link. `unknown`: nobody can say it.
 */
export type NamedReaders = { people: string[] } | 'open' | 'unknown';
/** An address as it is compared, in small letters. Null: it is none. */
export function addressIn(said: string): string | null {
  const small = said.trim().toLowerCase();
  return /^[^\s@"'<>,;:\\]{1,64}@[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])$/.test(small) ? small : null;
}
/** `others`: what the service has as the address of each. */
export function namedBy(others: readonly string[]): NamedReaders {
  const people = others.flatMap((x) => addressIn(x) ?? []);
  return people.length < others.length ? 'open' : { people: [...new Set(people)].sort() };
}
/** Of two lists the one that lets more people in. One that nobody knows counts as more than the owner alone. */
export const wider = (a: WhoCanOpen, b: WhoCanOpen): WhoCanOpen =>
  a === 'shared' || b === 'shared' ? 'shared' : a === 'only_owner' ? b : a;
/** `space`: that of the bot. An account of another one is not there for it. */
export type CloudAccount = Pick<Account, 'id' | 'space'>;

/** A request to this service waits for its turn, until then by the clock on the wall. */
export interface Waits {
  service: string;
  until: number;
}

/** The files of an account in the cloud. They are read, and a sheet is changed where the owner has switched that on. The port `cloudFiles`. */
export interface CloudFiles {
  /** The service's own search: one request, and facts alone. */
  search(
    a: CloudAccount,
    q: CloudQuery,
    limit: number,
    signal?: AbortSignal,
  ): Promise<{ hits: CloudFile[]; truncated: boolean }>;
  meta(a: CloudAccount, fileId: string, signal?: AbortSignal): Promise<CloudFile>;
  /** By the service's own list of permissions. It is asked again at each use, for it changes at any time. */
  access(a: CloudAccount, fileId: string, signal?: AbortSignal): Promise<WhoCanOpen>;
  /** Who they are, each time asked anew as well. */
  people(a: CloudAccount, fileId: string, signal?: AbortSignal): Promise<NamedReaders>;
  /**
   * Who beside the owner has written a version of it after the state `since`, as `stateIn` says that. A service that keeps
   * no such list, or none with addresses, answers `unknown`, and so does one that has not kept that state.
   */
  writers(a: CloudAccount, fileId: string, since: string, signal?: AbortSignal): Promise<NamedReaders>;
  /** The same of a new file that `upload` puts beside this one: it takes the rights of the folder that it comes into. */
  accessBeside(a: CloudAccount, file: CloudFile, signal?: AbortSignal): Promise<WhoCanOpen>;
  /** The file that a call names by its id or a link, and the account that can open it. */
  locate(
    space: string,
    f: NamedFile,
    signal?: AbortSignal,
  ): Promise<{ account: CloudAccount & { label: string }; file: CloudFile }>;
  /** The suite of an account, also while it is signed out: whose service it is at. Null: there is no such account any more. */
  suiteOf(accountId: string): string | null;
  /** The other accounts of its space at this suite. One of them may open what this one cannot open now. */
  others(a: CloudAccount, suite: string | null): CloudAccount[];
  /** What is in it at one moment, for a reader of ours. `file`: as `locate` or `meta` has just told it. */
  read(a: CloudAccount, file: CloudFile, o: { runId?: string; signal?: AbortSignal }): Promise<Content>;
  /** Does this work, and says of each request in it that waits for its turn until when, and with null that it goes on. */
  telling<T>(tells: (w: Waits | null) => void, work: () => Promise<T>): Promise<T>;
  /** Whether the owner has allowed this account to change files, beside reading them. */
  mayWrite(a: CloudAccount): boolean;
  /**
   * Changes a sheet where it is, in one batch that is sent once. `mayGo` is asked right before it goes out. Throws
   * `outcome_unknown` when the answer was lost or a part of a workbook was not taken; after any other error nothing was
   * changed. `Later` and `Stale` ask for a new plan. `book`: what the steps were planned on, read again before they go.
   */
  change(
    a: CloudAccount,
    file: CloudFile,
    o: { steps: readonly Step[]; book: InBook; mayGo: () => void; runId?: string; signal?: AbortSignal },
  ): Promise<void>;
  /** Whether this file is one that is changed where it is: a sheet of Google, or a workbook in an account with a proof. */
  isInPlace(a: CloudAccount, file: CloudFile): boolean;
  /** The proof of this account, by the sign-in that it has now (rule 33). */
  proofOf(a: CloudAccount): Proof;
  noteProof(a: CloudAccount, proof: Proof): void;
  /** What lies beside this file under a name, or null. */
  beside(a: CloudAccount, file: CloudFile, name: string, signal?: AbortSignal): Promise<CloudFile | null>;
  /**
   * Puts a new file beside another one, and never over one (rule 33). `mayGo` hears the id that the file will have where
   * the service gives it beforehand. `isBeside`: false when the service let it lie only at the top of the drive.
   */
  upload(
    a: CloudAccount,
    file: CloudFile,
    o: NewFile & { mayGo: (id: string | null) => void; runId?: string; signal?: AbortSignal },
  ): Promise<{ file: CloudFile; isBeside: boolean }>;
  /** A file in the folder that the service keeps for Xinu Bot alone. */
  makeOwn(a: CloudAccount, o: NewFile & { signal?: AbortSignal }): Promise<CloudFile>;
  removeOwn(a: CloudAccount, name: string, signal?: AbortSignal): Promise<void>;
  /** Into the workspace of this run. */
  download(
    a: CloudAccount,
    fileId: string,
    o: { runId: string; maxBytes: number; signal?: AbortSignal },
  ): Promise<FileRecord>;
  /**
   * Into the store, for a file that the owner has chosen. A document or a presentation that exists at the service alone
   * comes as a PDF that the service makes of it, and `name` says so. A sheet is never made into something else (rule 55).
   * `expected`: its state, by `stateIn`, when it was chosen. In any other one nothing is read of it, and `conflict` is thrown.
   */
  keep(
    a: CloudAccount,
    fileId: string,
    o: { maxBytes: number; signal?: AbortSignal; expected?: string },
  ): Promise<{ blob: string; name: string; labels: Labels }>;
}

/** `gsheet`: no file but the answer of the service on a sheet of its own. `suffix`: of what it made a file of. */
export interface Content {
  bytes: Buffer;
  form?: 'gsheet';
  suffix?: string;
}

/** One service with files. */
export interface Drive {
  /** The id of its descriptor. */
  id: string;
  /** Who runs it, as the owner knows them. */
  by: string;
  suite: string;
  /** A piece of the sentence "Xinu Bot reads …". */
  reads: string;
  scope: string;
  /** What the sign-in asks for beside it once the owner lets bots change files here, and how that is said to them. */
  writes: { scopes: string[]; asks: string };
  /** What this service means by a 403. */
  meaning(body: Json): Meaning;
  search(line: Line, q: Asked): Promise<{ hits: CloudFile[]; truncated: boolean }>;
  meta(line: Line, fileId: string): Promise<CloudFile>;
  access(line: Line, fileId: string): Promise<WhoCanOpen>;
  people(line: Line, fileId: string): Promise<NamedReaders>;
  writers?(line: Line, fileId: string, since: string): Promise<NamedReaders>;
  bytes(line: Line, fileId: string, o: Taking): Promise<void>;
  /** What exists at this service alone, as far as it can be read. Null: it cannot. */
  own?(line: Line, file: CloudFile, o: Taking): Promise<Omit<Content, 'bytes'> | null>;
  /** Changes a sheet where it is, in one request. */
  change(
    line: Line,
    file: CloudFile,
    o: { steps: readonly Step[]; book: InBook; mayGo: () => void },
  ): Promise<void>;
  beside(line: Line, file: CloudFile, name: string): Promise<CloudFile | null>;
  /** `into`: a file whose folder it goes to, or the folder of this app. */
  upload(
    line: Line,
    into: CloudFile | 'own',
    o: NewFile & { mayGo: (id: string | null) => void },
  ): Promise<{ file: CloudFile; isBeside: boolean }>;
  /** Takes a file out of the folder of this app. */
  removeOwn?(line: Line, name: string): Promise<void>;
  /** The id in the drive of this account of what a link leads to. */
  linked?(line: Line, link: URL): Promise<string>;
  /** For what exists at the service alone and can be printed there. */
  asPdf?(line: Line, fileId: string, o: Taking): Promise<void>;
  /** The name of the file that was changed last, for the proof that the sign-in works. */
  newest(line: Line): Promise<string | null>;
}
/** Where the bytes of a file go, and how many of them at most. */
export interface Taking {
  maxBytes: number;
  into: (part: Buffer) => void;
}
/** `busy`: later. `null`: only that this is not allowed. */
export type Meaning = 'busy' | ConnectionReason | null;

/** A query in which everything was looked at. */
export interface Asked {
  words: string[];
  kinds: string[];
  from?: number;
  until?: number;
  who?: string;
  limit: number;
}

const MOST_HITS = 20;
const MOST_WORDS = 10;
const WORD = 100;
const DAY_MS = 24 * 60 * 60 * 1000;
const KIND = /^[a-z]+\/[a-z0-9.+-]*$/;
const TIME = /^\d{4}-\d\d-\d\d(T\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d))?$/;
const invalid = (field: string): never => {
  throw new XinuError('invalid_argument', `a search for files cannot use this: ${field}`, { field });
};

/** Checks what is asked before anything goes out. A search without a word would be a list of everything. */
export function asked(q: CloudQuery, limit: number): Asked {
  // A quotation mark has a meaning of its own in the search of both services.
  const words = q.words.map((w) => plain(w.replaceAll('"', ' '), WORD)).filter((w) => w !== '');
  if (words.length === 0 || words.length > MOST_WORDS) invalid('words');
  const kinds = (q.kinds ?? []).map((k) => k.toLowerCase());
  if (kinds.length > MOST_WORDS || kinds.some((k) => !KIND.test(k))) invalid('kinds');
  const at = (field: 'from' | 'to'): number | undefined => {
    const text = q[field];
    if (text === undefined) return undefined;
    const ms = TIME.test(text) ? Date.parse(text) : Number.NaN;
    if (Number.isNaN(ms)) invalid(field);
    return field === 'to' && !text.includes('T') ? ms + DAY_MS - 1 : ms;
  };
  const [from, until] = [at('from'), at('to')];
  const who = plain(q.who ?? '', WORD);
  return {
    ...{ words, kinds, limit: Math.min(Math.max(Math.trunc(limit), 1), MOST_HITS) },
    ...(from === undefined ? {} : { from }),
    ...(until === undefined ? {} : { until }),
    ...(who === '' ? {} : { who }),
  };
}

/** The part of a query that a service does not answer itself. */
export function fits(f: CloudFile, q: Pick<Asked, 'kinds' | 'from' | 'until' | 'who'>): boolean {
  const { kinds, from = -Infinity, until = Infinity, who } = q;
  const type = f.mediaType.toLowerCase();
  const isKind = kinds.length === 0 || kinds.some((k) => (k.endsWith('/') ? type.startsWith(k) : type === k));
  const isBy = who === undefined || folded(`${f.owner} ${f.sharedBy ?? ''}`).includes(folded(who));
  return isKind && isBy && f.dates.changed >= from && f.dates.changed <= until;
}
const folded = (text: string): string =>
  text
    .normalize('NFD')
    .replaceAll(/\p{Mn}+/gu, '')
    .toLowerCase();

/**
 * What changes with what is in the file: the version that its service names. Only where it names none the time of the last
 * change stands for it, which a program can set and two changes can share.
 */
export const stateIn = (f: CloudFile): string =>
  // One of which its service names no version has at least the time of its last change.
  f.version === '' || (f.size === 0 && f.mediaType.startsWith('application/vnd.google-apps.'))
    ? `changed ${f.dates.changed}`
    : f.version;
/** The time that such a state has in the place of a version. */
export function changedIn(state: string): number | null {
  const at = /^changed (\d+)$/.exec(state)?.[1];
  return at === undefined ? null : Number(at);
}

const FILE_ID = /^[A-Za-z0-9!_-]{1,200}$/;
export const isFileId = (id: string): boolean => FILE_ID.test(id);

// An answer is from outside: what is not of the kind that is expected counts as missing.

export const objectOf = (v: Json | undefined): JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? v : {};
export const listOf = (v: Json | undefined): JsonObject[] => (Array.isArray(v) ? v.map(objectOf) : []);
export const textOf = (v: Json | undefined): string => (typeof v === 'string' ? v : '');
export const sizeOf = (v: Json | undefined): number => {
  const n = Number(v ?? 0);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
};
export const timeOf = (v: Json | undefined): number => {
  const ms = Date.parse(textOf(v));
  return Number.isNaN(ms) ? 0 : ms;
};
const NAME = 255;
export const nameOf = (v: Json | undefined): string => plain(textOf(v), NAME);
/** "Sam Example <sam@home.example>", or the one of both that is known. */
export function personOf(name: Json | undefined, address: Json | undefined): string {
  const [n, a] = [plain(textOf(name)), plain(textOf(address))];
  return n === '' || a === '' || n === a ? n || a : `${n} <${a}>`;
}
