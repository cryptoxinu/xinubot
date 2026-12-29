import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib';
import { decoded, isOffice, isPage, isQuiet, withoutOutward } from './outward.ts';
import { textOf } from './read.ts';

/** A file as it goes to the owner: whoever opens it asks nobody outside for anything. */
export interface Quieted {
  data: Buffer;
  /** How many things it would have loaded or run by itself. With none it is as it was, byte for byte. */
  removed: number;
  /** Nobody could look into it, as with one that has a password. It is as it was, and may load what it names. */
  isUnread?: true;
}

/**
 * What a stranger had a word in is told to load nothing (S1); it is never held back for that. `isOwn`: the bot wrote it for
 * the owner, so what runs in it stays and reaches nobody.
 */
export function quieted(name: string, data: Buffer, { isOwn }: { isOwn: boolean }): Quieted {
  const asItIs = { data, removed: 0 };
  if (isOffice(name)) return quietOffice(data);
  const text = textOf(data);
  if (!isPage(name, text ?? '')) return asItIs;
  if (text !== null && isQuiet(text)) return asItIs;
  // The letters of an older encoding stay what they are, for all that is put before them is plain.
  const read = text ?? data.toString('latin1').replace(/^(?:\xff\xfe|\xfe\xff)/, '');
  const { text: next, removed } = withoutOutward(read, { keepsScripts: isOwn });
  return removed === 0 ? asItIs : { data: Buffer.from(next, text === null ? 'latin1' : 'utf8'), removed };
}

const MAX_PART = 20 * 1024 * 1024;
const [LOCAL, ENTRY, END] = [0x04034b50, 0x02014b50, 0x06054b50];
/** Sizes stand behind the data; the file is encrypted. */
const [SIZES_BEHIND, LOCKED] = [8, 1];
const TOO_LARGE = 0xffffffff;
const HOLDS_ADDRESSES = /\.rels$|^content\.xml$|^styles\.xml$/i;

interface Entry {
  name: string;
  /** As its own list of contents has it, without the name. */
  head: Buffer;
  nameBytes: Buffer;
  rest: Buffer;
  method: number;
  raw: Buffer;
}
/** The parts of a zip file, by its own list of contents. */
function entriesOf(data: Buffer): Entry[] {
  const end = data.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
  if (end < 0) throw new Error('no zip file');
  let at = data.readUInt32LE(end + 16);
  return Array.from({ length: data.readUInt16LE(end + 10) }, () => {
    if (data.readUInt32LE(at) !== ENTRY) throw new Error('a broken list');
    const head = Buffer.from(data.subarray(at, at + 46));
    const [size, whole, local] = [20, 24, 42].map((n) => head.readUInt32LE(n)) as [number, number, number];
    if ([size, whole, local].includes(TOO_LARGE) || (head.readUInt16LE(8) & LOCKED) !== 0)
      throw new Error('packed in an unknown way');
    const [name, extra, comment] = [28, 30, 32].map((n) => head.readUInt16LE(n)) as [number, number, number];
    const nameBytes = data.subarray(at + 46, at + 46 + name);
    const rest = data.subarray(at + 46 + name, at + 46 + name + extra + comment);
    at += 46 + name + extra + comment;
    const start = local + 30 + data.readUInt16LE(local + 26) + data.readUInt16LE(local + 28);
    if (data.readUInt32LE(local) !== LOCAL || start + size > data.length) throw new Error('a broken part');
    const raw = data.subarray(start, start + size);
    return { name: nameBytes.toString('utf8'), head, nameBytes, rest, method: head.readUInt16LE(10), raw };
  });
}

/** What an office file names outside that its program fetches when it is opened: a picture, a template, a linked book. */
export function quietOffice(data: Buffer): Quieted {
  try {
    const entries = entriesOf(data);
    let removed = 0;
    const next = entries.map((e): Entry => {
      if (!HOLDS_ADDRESSES.test(e.name)) return e;
      if (e.method !== 0 && e.method !== 8) throw new Error('packed in an unknown way');
      const bytes = e.method === 0 ? e.raw : inflateRawSync(e.raw, { maxOutputLength: MAX_PART });
      const found = withoutAddresses(e.name, lettersOf(bytes));
      if (found.removed === 0) return e;
      removed += found.removed;
      return packed(e, Buffer.from(found.text));
    });
    return removed === 0 ? { data, removed } : { data: zipOf(next), removed };
  } catch {
    return { data, removed: 0, isUnread: true };
  }
}

/** These parts are read in the encoding that they begin with, as the programs do. */
function lettersOf(bytes: Buffer): string {
  const label =
    bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe ? 'utf-16be' : 'utf-8';
  const text = new TextDecoder(label).decode(bytes);
  return label === 'utf-8' ? text : text.replace(/^(<\?xml[^>]*?encoding\s*=\s*["'])[^"']*/i, '$1UTF-8');
}

/** An attribute may hold the sign that ends a tag. */
const REST = String.raw`(?:[^<>"']|"[^"<]*"|'[^'<]*')*`;
const RELATION = new RegExp(String.raw`<(?:[\w.-]+:)?Relationship\b${REST}>`, 'gi');
const valueOf = (tag: string, name: string): string =>
  decoded(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(tag)?.slice(1).join('') ?? '');
/** Where a program finds nothing, and asks nobody. */
const NOWHERE = 'NULL';
/** Every address in an open document but that of a link in the text. */
const HREF =
  /(<(?!text:a\b)[\w:-]+(?:\s+[\w:.-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*?\s+xlink:href\s*=\s*)("[^"<]*"|'[^'<]*')/gi;

/** A plain link in the text stays: somebody has to follow it. */
function withoutAddresses(name: string, text: string): { text: string; removed: number } {
  let removed = 0;
  if (/\.rels$/i.test(name)) {
    const next = text.replace(RELATION, (tag) => {
      const isFar = valueOf(tag, 'TargetMode').trim().toLowerCase() === 'external';
      if (!isFar || /\/hyperlink$/i.test(valueOf(tag, 'Type')) || valueOf(tag, 'Target') === NOWHERE)
        return tag;
      removed++;
      return tag.replace(/(\sTarget\s*=\s*)(?:"[^"]*"|'[^']*')/i, `$1"${NOWHERE}"`);
    });
    return { text: next, removed };
  }
  const next = text.replace(HREF, (all, before: string, said: string) => {
    if (!/^\s*(?:[a-z][a-z+.-]*:|\/\/)/i.test(decoded(said.slice(1, -1)))) return all;
    removed++;
    return `${before}""`;
  });
  return { text: next, removed };
}

function packed(e: Entry, bytes: Buffer): Entry {
  const raw = deflateRawSync(bytes);
  const head = Buffer.from(e.head);
  head.writeUInt16LE(8, 10);
  head.writeUInt32LE(crc32(bytes), 16);
  head.writeUInt32LE(raw.length, 20);
  head.writeUInt32LE(bytes.length, 24);
  return { ...e, head, method: 8, raw };
}

/** The parts in the order of the list, each as it was packed. */
function zipOf(entries: readonly Entry[]): Buffer {
  const bodies: Buffer[] = [];
  const list: Buffer[] = [];
  let at = 0;
  for (const e of entries) {
    const head = Buffer.from(e.head);
    head.writeUInt16LE(head.readUInt16LE(8) & ~SIZES_BEHIND, 8);
    head.writeUInt32LE(at, 42);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(LOCAL, 0);
    // What both have, from the version that is needed to the length of the name, stands in the same order.
    head.copy(local, 4, 6, 30);
    bodies.push(local, e.nameBytes, e.raw);
    list.push(head, e.nameBytes, e.rest);
    at += local.length + e.nameBytes.length + e.raw.length;
  }
  const size = list.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(END, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(size, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...bodies, ...list, end]);
}
