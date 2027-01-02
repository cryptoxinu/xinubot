import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { join } from 'node:path';
import { frontOf } from '../bots/front-matter.ts';
import { readCommit } from '../bots/git/commits.ts';
import { Repository } from '../bots/git/branch.ts';
import { blobAt } from '../bots/git/trees.ts';
import { SPACE_NAMES } from '../bots/names.ts';
import { sealFor } from '../backup/seal.ts';
import { XinuError, diskError } from '../errors.ts';
import type { SqlDriver } from '../store/driver.ts';
import { openDatabase } from '../store/driver-node-sqlite.ts';
import { earlierData } from './earlier.ts';
import { type Asked, Content, type Counts, type FileOut } from './gather.ts';
import type { Works } from './notes.ts';
import { Dates, chatPage, earlierPage, knownPage, startPage } from './pages.ts';
import { FORMAT, type Part, tarOf, tarSize } from './tar.ts';
import type { LeftOut } from './what.ts';

export interface LookOrder extends Asked {
  /** A copy of the database that nobody writes to. */
  database: string;
  /** The data folder. Files and the history of `home/` are read there by their digests. */
  root: string;
  works: Works;
  at: number;
}
export interface MakeOrder extends LookOrder {
  to: string;
  /** Public halves alone. Each of them opens the file by itself. */
  recipients: string[];
}
export interface Look {
  counts: Counts;
  /** In bytes, and rather more than less. */
  size: number;
  leftOut: LeftOut[];
}
export interface MadeExport {
  sha256: string;
  size: number;
  counts: Counts;
  leftOut: LeftOut[];
}

const MB = 1024 * 1024;
/** Room for the age header with both recipients and the nonce, then one tag per chunk. */
const SEAL_HEADER = 4096;
const SEAL_CHUNK = 64 * 1024;
const SEAL_TAG = 16;

/** What an export of this space would hold, and how large it is. It writes nothing. */
export function lookAt(p: LookOrder): Promise<Look> {
  return reading(p, (db, content) => {
    const plain = tarSize(partsOf(db, content, p));
    const sealed = plain + SEAL_HEADER + SEAL_TAG * Math.ceil(plain / SEAL_CHUNK);
    const size = Math.ceil(sealed / MB) * MB;
    return { counts: content.counts, size, leftOut: content.leftOut };
  });
}

/**
 * Writes the export as one sealed file. The archive goes into the seal as it is made, so no plain one ever lies on a
 * disk. The same copy and the same time give the same archive.
 */
export function makeExport(p: MakeOrder): Promise<MadeExport> {
  return reading(p, async (db, content) => {
    const archive = ReadableStream.from<Uint8Array>(tarOf(partsOf(db, content, p), p.at));
    const { sha256, size } = await sealFor(archive, p.to, p.recipients);
    return { sha256, size, counts: content.counts, leftOut: content.leftOut };
  });
}

/** Both the preview and the archive count only files that read back whole. */
async function reading<T>(p: LookOrder, fn: (db: SqlDriver, content: Content) => T | Promise<T>): Promise<T> {
  const db = openDatabase(p.database, { waitMs: 0, readOnly: true });
  try {
    db.exec('BEGIN');
    const first = contentOf(db, p);
    const lost = await damagedOf(first, p.root);
    return await fn(db, lost.size === 0 ? first : contentOf(db, p, lost));
  } catch (e) {
    throw diskError(e);
  } finally {
    db.close();
  }
}

const gitOf = (root: string): string => join(root, 'home', '.git');
const commitOf = (db: SqlDriver): string | null => {
  const row = db.prepare("SELECT value FROM meta WHERE key = 'home_commit'").get();
  return row === undefined ? null : String(row['value']);
};
const contentOf = (db: SqlDriver, p: LookOrder, lost?: ReadonlySet<string>): Content =>
  new Content(db, {
    ...{ space: p.space, device: p.device, blobs: join(p.root, 'blobs'), git: gitOf(p.root) },
    ...{ commit: commitOf(db), works: p.works },
    ...(lost === undefined ? {} : { lost }),
  });

/** Files that lie there with their right size, and are not what their names say. */
async function damagedOf(content: Content, root: string): Promise<Set<string>> {
  const lost = new Set<string>();
  for (const { sha256, path } of content.files.values()) {
    if (path === null) continue;
    const hash = createHash('sha256');
    try {
      for await (const part of createReadStream(join(root, 'blobs', sha256))) hash.update(part as Buffer);
      if (hash.digest('hex') !== sha256) lost.add(sha256);
    } catch {
      // One that cannot be read is as bad, and the page says so in its place.
      lost.add(sha256);
    }
  }
  return lost;
}

/** The name that the owner gave a bot. */
function botNames(db: SqlDriver, root: string): (bot: string) => string {
  const commit = commitOf(db);
  if (commit === null) return (bot) => bot;
  const { objects } = new Repository(gitOf(root));
  const { tree } = readCommit(objects, commit);
  return (bot) => {
    const oid = blobAt(objects, tree, `bots/${bot}/BOT.yaml`);
    if (oid === null) return bot;
    try {
      const { name } = frontOf(`---\n${objects.body(oid, 'blob').toString('utf8')}\n---\n`);
      return typeof name === 'string' && name.trim() !== '' ? name : bot;
    } catch {
      return bot;
    }
  };
}

const textPart = (path: string, text: string): Part => ({
  path,
  size: Buffer.byteLength(text),
  data: bytesOf([text]),
});
const sizeOf = (texts: () => Iterable<string>): number => {
  let size = 0;
  for (const text of texts()) size += Buffer.byteLength(text);
  return size;
};
function* bytesOf(texts: Iterable<string>): Generator<Uint8Array> {
  for (const text of texts) yield Buffer.from(text);
}

function* partsOf(db: SqlDriver, content: Content, p: LookOrder): Generator<Part> {
  const written: { path: string; size: number; sha256: string }[] = [];
  /** The preview needs only the length of the digest. The writer fills it in as the bytes go by. */
  const noted = (part: Part): Part => {
    const entry = { path: part.path, size: part.size, sha256: '0'.repeat(64) };
    written.push(entry);
    return {
      ...part,
      data: (async function* () {
        const hash = createHash('sha256');
        for await (const chunk of part.data) {
          hash.update(chunk);
          yield chunk;
        }
        entry.sha256 = hash.digest('hex');
      })(),
    };
  };
  const dates = new Dates(content.zone);
  const nameOf = botNames(db, p.root);
  const { chats, earlierChats, notes, leftOut } = content;
  const space = SPACE_NAMES[p.space] ?? p.space;
  yield noted(
    textPart(
      'Start Here.html',
      startPage({
        space,
        at: p.at,
        dates,
        chats,
        earlierChats,
        notes: notes.length,
        files: content.counts.files,
        leftOut,
      }),
    ),
  );
  yield noted(textPart('What I Know.html', knownPage(content.facts(), content.people(), dates)));
  const byId = new Map(chats.map((c) => [c.id, c]));
  for (const chat of chats) {
    const before = chat.goesOnFrom === null ? null : byId.get(chat.goesOnFrom);
    const body = chatPage(chat, content.items(chat), { dates, botName: nameOf(chat.bot), before });
    yield noted(textPart(chat.path, body));
  }
  for (const chat of earlierChats) yield noted(textPart(chat.path, earlierPage(chat, dates)));
  for (const note of notes) yield noted(textPart(note.out, note.text));
  for (const f of content.files.values()) if (f.path !== null) yield noted(filePart(f, f.path, p.root));
  const data = (): Iterable<string> => dataOf(content, p.space, p.at);
  yield noted({ path: 'data.json', size: sizeOf(data), data: bytesOf(data()) });
  // Last, so that whoever reads the archive knows that nothing is missing before it.
  const inventory = { version: FORMAT, space: p.space, at: p.at, files: written, leftOut };
  yield textPart('inventory.json', `${JSON.stringify(inventory, null, 1)}\n`);
}

const filePart = (f: FileOut, path: string, root: string): Part => ({
  ...{ path, size: f.size },
  data: (async function* () {
    const hash = createHash('sha256');
    for await (const part of createReadStream(join(root, 'blobs', f.sha256))) {
      hash.update(part as Buffer);
      yield part as Buffer;
    }
    // It was whole a moment ago, when the pages were written that link to it.
    if (hash.digest('hex') !== f.sha256)
      throw new XinuError('tool_failed', 'a file changed while it was read');
  })(),
});

/** `data.json`, chat by chat, so that a long history is never in memory at once. */
function* dataOf(content: Content, space: string, at: number): Generator<string> {
  const { leftOut, notes } = content;
  yield `{"version":${FORMAT},"space":${JSON.stringify(space)},"at":${at},\n"leftOut":${JSON.stringify(leftOut)},\n"chats":[`;
  let isFirst = true;
  for (const c of content.chats) {
    const { id, title, bot, at: since, isArchived, goesOnFrom, path } = c;
    const messages = content.items(c).map((i) => ({
      ...i,
      files: i.files.map((f) =>
        f.path === null
          ? { name: f.name, lost: true }
          : { name: f.name, path: f.path, mediaType: f.mediaType, size: f.size },
      ),
    }));
    yield `${isFirst ? '' : ','}\n${JSON.stringify({ id, title, bot, at: since, isArchived, goesOnFrom, page: path, messages })}`;
    isFirst = false;
  }
  yield `],\n"earlierChats":`;
  yield* earlierData(content.earlierChats);
  yield `,\n"facts":${JSON.stringify(content.facts())},\n"people":${JSON.stringify(content.people())}`;
  yield `,\n"lists":${JSON.stringify(content.lists())},\n"pages":${JSON.stringify(content.pages())}`;
  yield `,\n"notes":${JSON.stringify(notes.map((n) => ({ path: n.path, file: n.out })))}}\n`;
}
