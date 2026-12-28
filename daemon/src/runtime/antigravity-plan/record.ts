/**
 * What Google's program really offered the model, from its own record of the talk. The list in its first line is the same
 * whatever it offers, so it proves nothing (seen 2026-12-27). For each request it notes in the database of the talk what
 * went out, and the newest note named exactly the tools of the request in every setup that was tried. Older notes lose
 * their list as the talk goes on, so only the newest is read.
 *
 * The form of the note is not published. It is read at the one place where the names stood, and nowhere else: when that
 * place is empty or has another form, there is no answer, and without an answer no talk begins.
 */
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { openDatabase } from '../../store/driver-node-sqlite.ts';

const PLAIN = /^[0-9a-f-]{36}$/;
/** The fields that lead to one tool of the request, and the one with its name (version 1.6.4). */
const TOOL = [1, 8];
const NAME = 1;

/** The tools of the newest request of a talk, by name. Null: there is no such record, or it does not say. */
export function offeredIn(folder: string, talk: string): string[] | null {
  if (!PLAIN.test(talk)) return null;
  const file = join(folder, 'conversations', `${talk}.db`);
  if (lstatSync(file, { throwIfNoEntry: false })?.isFile() !== true) return null;
  try {
    const note = newestIn(file);
    return note === null ? null : listIn(note);
  } catch {
    return null;
  }
}

/** The program writes there meanwhile. It is opened for reading alone, and no code of its own runs in it. */
function newestIn(file: string): Buffer | null {
  const db = openDatabase(file, { waitMs: 2000, readOnly: true });
  try {
    db.exec('PRAGMA trusted_schema = OFF; PRAGMA cell_size_check = ON;');
    const data = db.prepare('SELECT data FROM gen_metadata ORDER BY idx DESC LIMIT 1').get()?.['data'];
    return data instanceof Uint8Array ? Buffer.from(data) : null;
  } finally {
    db.close();
  }
}

/** The names of the tools in one note. Null: it holds none, or one of them has not exactly one name. */
export function listIn(note: Buffer): string[] | null {
  let tools: Buffer[] | null = [note];
  for (const field of TOOL) tools = every(tools, (part) => partsOf(part, field));
  if (tools === null || tools.length === 0) return null;
  const names = tools.map((tool) => partsOf(tool, NAME));
  return names.every((n) => n?.length === 1) ? names.map((n) => n?.[0]?.toString('utf8') ?? '') : null;
}
function every(parts: readonly Buffer[] | null, open: (part: Buffer) => Buffer[] | null): Buffer[] | null {
  const opened = (parts ?? []).map(open);
  return parts === null || opened.includes(null) ? null : opened.flatMap((p) => p ?? []);
}

/** The parts with this number in a message of the wire format of protocol buffers. Null: it is no such message. */
function partsOf(bytes: Buffer, field: number): Buffer[] | null {
  const found: Buffer[] = [];
  let at = 0;
  const number = (): number | null => {
    let [value, scale] = [0, 1];
    for (let n = 0; n < 10; n++) {
      const b = bytes[at++];
      if (b === undefined) return null;
      value += (b & 127) * scale;
      if (b < 128) return value;
      scale *= 128;
    }
    return null;
  };
  while (at < bytes.length) {
    const key = number();
    if (key === null || key < 8) return null;
    const kind = key % 8;
    if (kind === 0) {
      if (number() === null) return null;
    } else if (kind === 1) at += 8;
    else if (kind === 5) at += 4;
    else if (kind === 2) {
      const size = number();
      if (size === null || at + size > bytes.length) return null;
      if (Math.floor(key / 8) === field) found.push(bytes.subarray(at, at + size));
      at += size;
    } else return null;
    if (at > bytes.length) return null;
  }
  return found;
}

/** Ours, each once, the three that no setting takes away, and nothing else. Null: it is so. */
export function strangeIn(
  list: readonly string[],
  ours: ReadonlySet<string>,
  left: readonly string[],
): string | null {
  const extra = list.filter((n) => !ours.has(n) && !left.includes(n));
  const missing = [...ours].filter((n) => !list.includes(n));
  if (extra.length > 0)
    return `it offers ${extra
      .slice(0, 5)
      .map((n) => n.slice(0, 60))
      .join(', ')}`;
  if (missing.length > 0) return `it does not offer ${missing.slice(0, 5).join(', ')}`;
  return new Set(list).size === list.length ? null : 'it offers one tool twice';
}
