import { inflateSync } from "node:zlib";

/**
 * A second parser for a PDF that was made of pictures alone. It shares no code with what wrote the file, takes only the
 * plainest form of the format, and names everything that a page and its picture do not need. A file that it cannot follow
 * to the last byte is no good file here.
 */
type Name = { name: string };
type Ref = { ref: number };
type Dict = Map<string, Value>;
type Value = null | boolean | number | Buffer | Name | Ref | Value[] | Dict;
interface Thing {
  value: Value;
  stream?: Buffer;
}
const isDict = (v: Value | undefined): v is Dict => v instanceof Map;
const isRef = (v: Value | undefined): v is Ref =>
  typeof v === "object" && v !== null && !(v instanceof Map) && "ref" in v;
const nameOf = (v: Value | undefined): string =>
  typeof v === "object" && v !== null && !(v instanceof Map) && "name" in v
    ? v.name
    : "";

class Bad extends Error {}
const SPACE = new Set([0, 9, 10, 12, 13, 32]);
const ENDS = new Set([...SPACE, ...Buffer.from("()<>[]{}/%")]);

class Tokens {
  at = 0;
  readonly b: Buffer;
  constructor(b: Buffer) {
    this.b = b;
  }
  space(): void {
    while (this.at < this.b.length && SPACE.has(this.b[this.at] as number))
      this.at++;
  }
  is(word: string): boolean {
    return this.b.toString("latin1", this.at, this.at + word.length) === word;
  }
  take(word: string): void {
    this.space();
    if (!this.is(word))
      throw new Bad(`"${word}" is missing at byte ${this.at}`);
    this.at += word.length;
  }
  word(): string {
    const from = this.at;
    while (this.at < this.b.length && !ENDS.has(this.b[this.at] as number))
      this.at++;
    return this.b.toString("latin1", from, this.at);
  }
  value(): Value {
    this.space();
    const c = String.fromCharCode(this.b[this.at] ?? 0);
    if (this.is("<<")) {
      this.at += 2;
      const d: Dict = new Map();
      for (;;) {
        this.space();
        if (this.is(">>")) {
          this.at += 2;
          return d;
        }
        const key = nameOf(this.value());
        if (key === "" || d.has(key))
          throw new Bad(`a dictionary is not sound at byte ${this.at}`);
        d.set(key, this.value());
      }
    }
    if (c === "[") {
      this.at++;
      const all: Value[] = [];
      for (;;) {
        this.space();
        if (this.is("]")) {
          this.at++;
          return all;
        }
        all.push(this.value());
      }
    }
    if (c === "/") {
      this.at++;
      return {
        name: this.word().replaceAll(/#([0-9a-f]{2})/gi, (_, h: string) =>
          String.fromCharCode(parseInt(h, 16)),
        ),
      };
    }
    if (c === "<") {
      const end = this.b.indexOf(">", this.at);
      if (end < 0) throw new Bad("a text has no end");
      const hex = this.b
        .toString("latin1", this.at + 1, end)
        .replaceAll(/\s/g, "");
      this.at = end + 1;
      return Buffer.from(hex, "hex");
    }
    if (c === "(") return this.text();
    const word = this.word();
    if (word === "true" || word === "false") return word === "true";
    if (word === "null") return null;
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(word))
      throw new Bad(`unknown word at byte ${this.at}`);
    const after = this.at;
    if (/^\d+$/.test(word)) {
      const m = /^\s+(\d+)\s+R(?![A-Za-z])/.exec(
        this.b.toString("latin1", after, after + 24),
      );
      if (m !== null) {
        this.at = after + m[0].length;
        return { ref: Number(word) };
      }
    }
    return Number(word);
  }
  private text(): Buffer {
    const from = ++this.at;
    for (let depth = 1; depth > 0; this.at++) {
      if (this.at >= this.b.length) throw new Bad("a text has no end");
      const c = this.b[this.at];
      if (c === 92) this.at++;
      else if (c === 40) depth++;
      else if (c === 41) depth--;
    }
    return this.b.subarray(from, this.at - 1);
  }
}

export interface Census {
  pages: number;
  pictures: number;
  /** What is in the file and belongs to no page made of a picture. Empty: nothing. */
  residues: string[];
  /** The keys that each kind of object has, for the one who writes the list below. */
  seen: Record<string, string[]>;
}

const MAY: Record<string, readonly string[]> = {
  trailer: ["Size", "Root", "Info", "ID"],
  catalog: ["Type", "Pages", "Version"],
  pages: ["Type", "Kids", "Count", "MediaBox", "Parent"],
  page: ["Type", "Parent", "Resources", "Contents", "MediaBox", "CropBox"],
  resources: ["ProcSet", "ColorSpace", "XObject", "ExtGState"],
  contents: ["Length", "Filter"],
  picture: [
    ...[
      "Type",
      "Subtype",
      "Width",
      "Height",
      "BitsPerComponent",
      "ColorSpace",
      "Interpolate",
      "Intent",
    ],
    ...["Filter", "Length"],
  ],
  profile: ["Length", "Filter", "N", "Alternate"],
  state: ["Type", "ca", "CA", "BM", "AAPL:AA", "SA"],
  information: ["Producer", "CreationDate", "ModDate"],
};
/** What draws a picture and nothing else. */
const STEPS = new Set([
  "q",
  "Q",
  "cm",
  "Do",
  "gs",
  "cs",
  "sc",
  "scn",
  "CS",
  "SC",
  "ri",
  "i",
  "re",
  "W",
  "W*",
  "n",
]);
const PROFILE_BYTES = 4_096;

export function census(bytes: Buffer): Census {
  const out: Census = { pages: 0, pictures: 0, residues: [], seen: {} };
  try {
    count(bytes, out);
  } catch (e) {
    if (!(e instanceof Bad)) throw e;
    out.residues.push(`it cannot be followed: ${e.message}`);
  }
  return out;
}

function count(bytes: Buffer, out: Census): void {
  const t = new Tokens(bytes);
  if (!/^%PDF-1\.\d[\r\n]/.test(bytes.toString("latin1", 0, 9)))
    throw new Bad("the head is another one");
  const comment = (): void => {
    while (t.at < bytes.length && bytes[t.at] !== 10 && bytes[t.at] !== 13)
      t.at++;
  };
  comment();
  t.space();
  if (t.is("%")) comment();
  const things = new Map<number, Thing>();
  for (t.space(); !t.is("xref"); t.space()) {
    const n = t.value();
    const g = t.value();
    if (typeof n !== "number" || g !== 0)
      throw new Bad(`no object at byte ${t.at}`);
    if (things.has(n)) out.residues.push("an object stands in it twice");
    t.take("obj");
    const value = t.value();
    t.space();
    const thing: Thing = { value };
    if (t.is("stream")) {
      t.at += 6;
      if (t.is("\r\n")) t.at += 2;
      else t.at += 1;
      if (!isDict(value)) throw new Bad("a stream has no dictionary");
      const length = value.get("Length");
      const size = isRef(length) ? lengthOf(bytes, length.ref) : length;
      if (typeof size !== "number") throw new Bad("a stream has no length");
      thing.stream = bytes.subarray(t.at, t.at + size);
      t.at += size;
      t.take("endstream");
    }
    t.take("endobj");
    things.set(n, thing);
  }
  const table = /^xref\s+\d+ \d+\s+(?:\d{10} \d{5} [nf][ \r\n]{1,2})+/.exec(
    bytes.toString(
      "latin1",
      t.at,
      Math.min(bytes.length, t.at + 40 * (things.size + 8)),
    ),
  );
  if (table === null) throw new Bad("the table of the objects is another one");
  t.at += table[0].length;
  t.take("trailer");
  const trailer = t.value();
  t.take("startxref");
  t.value();
  t.space();
  t.take("%%EOF");
  t.space();
  if (t.at !== bytes.length)
    out.residues.push(
      "something stands behind the end, such as another state of the file",
    );
  if (!isDict(trailer)) throw new Bad("there is no trailer");

  const used = new Set<number>();
  const at = (v: Value | undefined): Thing => {
    if (!isRef(v)) return { value: v ?? null };
    used.add(v.ref);
    const thing = things.get(v.ref);
    if (thing === undefined) throw new Bad("an object is missing");
    return isRef(thing.value) ? at(thing.value) : thing;
  };
  const dict = (
    kind: string,
    v: Value | undefined,
  ): Thing & { value: Dict } => {
    const thing = at(v);
    if (!isDict(thing.value)) throw new Bad(`${kind} is no dictionary`);
    const keys = [...thing.value.keys()];
    out.seen[kind] = [...new Set([...(out.seen[kind] ?? []), ...keys])].sort();
    for (const key of keys)
      if (!MAY[kind]?.includes(key)) out.residues.push(`${kind} has /${key}`);
    at(thing.value.get("Length"));
    return thing as Thing & { value: Dict };
  };
  const plain = ({ value, stream }: Thing & { value: Dict }): Buffer => {
    if (stream === undefined) throw new Bad("a stream is missing");
    const filter = value.get("Filter");
    if (filter === undefined) return stream;
    if (nameOf(filter) !== "FlateDecode")
      throw new Bad(`a stream is packed as ${nameOf(filter) || "several"}`);
    return inflateSync(stream);
  };
  const colours = (v: Value | undefined): number => {
    const { value } = at(v);
    if (nameOf(value) === "DeviceRGB") return 3;
    if (nameOf(value) === "DeviceGray") return 1;
    if (!Array.isArray(value) || nameOf(value[0]) !== "ICCBased")
      throw new Bad("the colours are of another kind");
    const profile = dict("profile", value[1]);
    const data = plain(profile);
    if (
      data.length > PROFILE_BYTES ||
      data.toString("latin1", 36, 40) !== "acsp"
    )
      out.residues.push("the profile of the colours is no small one");
    at(profile.value.get("Alternate"));
    return Number(profile.value.get("N"));
  };

  dict("trailer", trailer);
  if (trailer.has("Info")) {
    const { value } = dict("information", trailer.get("Info"));
    const producer = value.get("Producer");
    if (
      Buffer.isBuffer(producer) &&
      !/^macOS Version [^)]{1,60}Quartz PDFContext/.test(
        producer.toString("latin1"),
      )
    )
      out.residues.push("its producer is another one");
  }
  const catalog = dict("catalog", trailer.get("Root")).value;
  const walk = (v: Value | undefined, depth: number): void => {
    const { value } = at(v);
    if (!isDict(value) || depth > 32)
      throw new Bad("the list of pages is not sound");
    if (nameOf(value.get("Type")) === "Pages") {
      dict("pages", v);
      const kids = at(value.get("Kids")).value;
      if (!Array.isArray(kids)) throw new Bad("the list of pages is not sound");
      for (const kid of kids) walk(kid, depth + 1);
      return;
    }
    out.pages++;
    dict("page", v);
    const resources = dict("resources", value.get("Resources")).value;
    const spaces = at(resources.get("ColorSpace")).value;
    if (isDict(spaces)) for (const one of spaces.values()) colours(one);
    const states = at(resources.get("ExtGState")).value;
    if (isDict(states)) for (const one of states.values()) dict("state", one);
    const pictures = at(resources.get("XObject")).value;
    if (!isDict(pictures) || pictures.size !== 1)
      out.residues.push("a page shows not just one picture");
    if (isDict(pictures))
      for (const one of pictures.values()) {
        const picture = dict("picture", one);
        if (nameOf(picture.value.get("Subtype")) !== "Image")
          throw new Bad("something drawn is no picture");
        out.pictures++;
        const [w, h, bits] = ["Width", "Height", "BitsPerComponent"].map((k) =>
          Number(picture.value.get(k)),
        );
        const size =
          ((w ?? 0) *
            (h ?? 0) *
            colours(picture.value.get("ColorSpace")) *
            (bits ?? 0)) /
          8;
        if (plain(picture).length !== size)
          out.residues.push("a picture holds more than its dots");
      }
    const steps = plain(dict("contents", value.get("Contents")));
    for (const step of stepsIn(steps))
      if (!STEPS.has(step)) out.residues.push(`a page is drawn with "${step}"`);
  };
  walk(catalog.get("Pages"), 0);
  if (used.size !== things.size)
    out.residues.push(`${things.size - used.size} objects belong to no page`);
  out.residues = [...new Set(out.residues)];
}

/** A length that stands in an object of its own, which may come later in the file. */
function lengthOf(bytes: Buffer, n: number): number {
  const m = new RegExp(`(?:^|[\\r\\n])${n} 0 obj\\s+(\\d+)\\s+endobj`).exec(
    bytes.toString("latin1"),
  );
  if (m === null) throw new Bad("a stream has no length");
  return Number(m[1]);
}

function stepsIn(content: Buffer): string[] {
  const t = new Tokens(content);
  const out: string[] = [];
  for (t.space(); t.at < content.length; t.space()) {
    const c = String.fromCharCode(content[t.at] as number);
    if (/[A-Za-z'"*]/.test(c))
      out.push(t.word() || content.toString("latin1", t.at, ++t.at));
    else t.value();
  }
  return out;
}
