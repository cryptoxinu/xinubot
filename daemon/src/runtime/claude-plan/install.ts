/**
 * Fetches and lays down the vendor's Claude Agent SDK on the owner's order, so the subscription lane can load it from a
 * folder of our own and never from whatever `node_modules` or `claude` program happens to be on the Mac (ruling 1,
 * R-147). The vendor's files are placed byte-for-byte as the registry served them and are never changed; a start of the
 * lane checks them again by digest (`verifyInstalled`). Nothing here runs an install script, fetches "latest", or trusts
 * a version the registry reports: only the exact versions and sha512 in `sdk-pins.json` are accepted.
 *
 * The fetch is injected (`FetchTarball`) so the daemon hands it the one guarded egress and a hermetic test hands it a
 * loopback registry of made-up packages. The archive reader takes a gzipped ustar tarball (what npm serves) and refuses
 * anything that is not a plain file or directory inside the package, or that would escape the folder, so a crafted
 * tarball cannot write outside the install or plant a symlink.
 */
import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { createGunzip, gunzipSync } from 'node:zlib';
import { XinuError } from '../../errors.ts';
import bundled from './sdk-pins.json' with { type: 'json' };

/** One package the installation fetches: a name, the exact version, its tarball and its sha512, from `sdk-pins.json`. */
export interface Pin {
  name: string;
  version: string;
  tarball: string;
  integrity: string;
  /** Present only on a platform binary; the installation takes the one whose platform is this Mac's. */
  platform?: string;
}

/** The whole pin file: the runtime's name, the SDK package and version it installs, its entry, and every pinned part. */
export interface Pins {
  runtime: string;
  package: string;
  version: string;
  /**
   * The Claude Code program version these packages carry (e.g. "2.1.358"). It is the version the `init` frame reports
   * and is checked against it (LN-12); it is distinct from `version`, which is the `@anthropic-ai/claude-agent-sdk`
   * package version (e.g. "0.3.358") used to name the install directory and fetch the tarballs.
   */
  programVersion: string;
  main: string;
  registry: string;
  packages: Pin[];
  /**
   * The sha256 over the whole laid-down tree (every file's name and content). When present it is the anti-tamper
   * backstop: a start recomputes it and refuses an install whose tree does not match, so editing a vendor file AND its
   * manifest together is still caught (LN-14). It can only be filled from a real install of the real packages; until
   * then verification still catches a single changed file and any extra planted file through the per-file digests.
   */
  digest?: string;
  /** The same for a runtime whose tree differs by platform. */
  digests?: Record<string, string>;
  /** Where the program lies in its platform package, by platform. Without it: `claude`, at the top of the package. */
  programs?: Record<string, string>;
  /** The packages hold their files at the top. Those of npm have a folder `package/` around everything. */
  isFlat?: boolean;
}

export const PINS = bundled as Pins;

/** Fetches one tarball by its pinned URL and gives its bytes. The daemon backs this with the guarded egress. */
export type FetchTarball = (url: string) => Promise<Uint8Array>;

/** Bounds on an archive, so a crafted or broken tarball cannot fill the disk. */
const MAX_FILE_BYTES = 64 * 1024 * 1024;
/**
 * A platform binary package carries one large native executable (the real `darwin-arm64` package is ~340 MB in four
 * files, one of them ≥ 85 MB), so its per-file cap is raised; ordinary packages keep the tight 64 MB cap (LN-1).
 */
const MAX_PLATFORM_FILE_BYTES = 512 * 1024 * 1024;
const MAX_TOTAL_BYTES = 1536 * 1024 * 1024;
const MAX_FILES = 40_000;

const installCommand = (runtime: string): string => `xinu runtime install ${runtime}`;
/** The command the owner runs to set the runtime up, named in every "not ready" sentence. */
export const INSTALL_COMMAND = installCommand('claude');
/** How the owner reads the runtime's name: "the Claude runtime". */
const titleOf = (runtime: string): string => `${runtime.charAt(0).toUpperCase()}${runtime.slice(1)}`;

/** This Mac as the pin file names a platform: `${platform}-${arch}`, e.g. `darwin-arm64`. */
export function thisPlatform(): string {
  return `${process.platform}-${process.arch}`;
}

/** Where a given version of the runtime is laid down, under the installation's data folder. */
export function versionDir(dataDir: string, version: string, runtime = 'claude'): string {
  return join(runtimeBase(dataDir, runtime), version);
}
function runtimeBase(dataDir: string, runtime: string): string {
  return join(dataDir, 'runtimes', runtime);
}
/** The SDK entry to import, inside an installed version folder. */
export function sdkEntry(dir: string, pins: Pins = PINS): string {
  return join(dir, 'node_modules', pins.package, pins.main);
}

/**
 * The vendor's own `claude` program the owner runs `/login` with: the native binary in this Mac's platform package
 * (e.g. `@anthropic-ai/claude-agent-sdk-darwin-arm64/claude`). This is the PROGRAM, not the library {@link sdkEntry}
 * returns (`sdk.mjs`), which the lane imports to drive the SDK. Naming the library here would tell the owner to run the
 * wrong file (LN-3).
 */
export function programEntry(dir: string, platform: string, pins: Pins = PINS): string {
  const [pkg] = pins.packages.filter((p) => p.platform === platform);
  if (pkg === undefined)
    throw new XinuError(
      'unsupported',
      `the ${titleOf(pins.runtime)} runtime is not pinned for this platform (${platform}); only ${supported(pins).join(', ')} are`,
    );
  return join(dir, 'node_modules', pkg.name, pins.programs?.[platform] ?? 'claude');
}

/** The pins this Mac needs: every shared package plus the one platform binary for `platform`. */
export function pinsFor(platform: string, pins: Pins = PINS): Pin[] {
  const shared = pins.packages.filter((p) => p.platform === undefined);
  const mine = pins.packages.filter((p) => p.platform === platform);
  if (mine.length === 0)
    throw new XinuError(
      'unsupported',
      `the ${titleOf(pins.runtime)} runtime is not pinned for this platform (${platform}); only ${supported(pins).join(', ')} are`,
    );
  return [...shared, ...mine];
}
function supported(pins: Pins): string[] {
  return [...new Set(pins.packages.flatMap((p) => (p.platform === undefined ? [] : [p.platform])))].sort();
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** What is recorded for one laid-down file: its sha256, and the stat fields the cheap per-start check reads (LN-14). */
interface FileRec {
  sha256: string;
  size: number;
  mtimeMs: number;
  /** Change time: unlike mtime it cannot be set back by a writer, so a file edited and then `touch`ed back is caught (LN-26). */
  ctimeMs: number;
  ino: number;
}

/** The record written beside an install: the version, the platform, the whole-tree digest, and every file's record. */
interface Manifest {
  version: string;
  platform: string;
  /** sha256 over the sorted `name\0sha256\n` list of every file, so the record's own integrity is self-checkable. */
  digest: string;
  files: Record<string, FileRec>;
}
const MANIFEST = 'xinu-install.json';

/** The sha256 over the whole tree: every file's relative name and content digest, names sorted, so it is stable. */
function treeDigest(shas: Record<string, string>): string {
  const h = createHash('sha256');
  for (const name of Object.keys(shas).sort()) h.update(`${name}\0${shas[name] ?? ''}\n`);
  return h.digest('hex');
}

/** Whether the whole tree is the one that was pinned. Pins that say none are held to their tarballs alone. */
function isPinnedTree(pins: Pins, platform: string, digest: string): boolean {
  const pinned = pins.digests?.[platform] ?? pins.digest;
  return pinned === undefined || pinned === digest;
}

function sha512Base64(bytes: Uint8Array): string {
  return createHash('sha512').update(bytes).digest('base64');
}
function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** Checks a tarball's bytes against its pinned `sha512-<base64>` integrity, throwing on any mismatch. */
function checkIntegrity(name: string, bytes: Uint8Array, integrity: string): void {
  const m = /^sha512-(.+)$/.exec(integrity);
  if (m === null) throw new XinuError('invalid_argument', `the pin for ${name} is not a sha512 integrity`);
  if (sha512Base64(bytes) !== m[1])
    throw new XinuError('tool_failed', `the download of ${name} did not match its pinned sha512`);
}

/** One entry read from a tarball: a path inside the package, whether it is a directory, its mode, and the file's bytes. */
interface Entry {
  path: string;
  dir: boolean;
  /** The unix permission bits from the header, masked to 0o777 (setuid/setgid/sticky stripped), so an exec bit survives. */
  mode: number;
  bytes: Uint8Array;
}

function octal(block: Uint8Array, at: number, len: number): number {
  let s = '';
  for (let i = at; i < at + len; i++) {
    const c = block[i];
    if (c === undefined || c === 0 || c === 0x20) continue;
    s += String.fromCharCode(c);
  }
  return s === '' ? 0 : parseInt(s, 8);
}
function str(block: Uint8Array, at: number, len: number): string {
  let end = at;
  while (end < at + len && block[end] !== 0) end++;
  return Buffer.from(block.subarray(at, end)).toString('utf8');
}

/**
 * Reads a gzipped ustar tarball into its entries. Handles the `package/` prefix npm adds, the ustar `prefix` field and
 * GNU/pax long names, and refuses anything that is not a regular file or directory (so a symlink, hardlink or device in
 * the archive is rejected, never followed). `most`: so many bytes it may have when it is unpacked.
 */
export function readTarGz(gz: Uint8Array, most?: number): Entry[] {
  const tar = gunzipSync(gz, most === undefined ? {} : { maxOutputLength: most });
  const entries: Entry[] = [];
  let longName: string | null = null;
  let paxPath: string | null = null;
  let off = 0;
  while (off + 512 <= tar.length) {
    const header = tar.subarray(off, off + 512);
    off += 512;
    if (header.every((b) => b === 0)) break; // end-of-archive
    const size = octal(header, 124, 12);
    const type = String.fromCharCode(header[156] ?? 0x30);
    const dataLen = Math.ceil(size / 512) * 512;
    const data = tar.subarray(off, off + size);
    off += dataLen;
    if (type === 'L') {
      longName = Buffer.from(data).toString('utf8').replace(/\0+$/, '');
      continue;
    }
    if (type === 'x' || type === 'g') {
      paxPath = paxField(Buffer.from(data).toString('utf8'), 'path');
      continue;
    }
    const prefix = str(header, 345, 155);
    const raw = str(header, 0, 100);
    const name = paxPath ?? longName ?? (prefix === '' ? raw : `${prefix}/${raw}`);
    longName = null;
    paxPath = null;
    if (type !== '0' && type !== '\0' && type !== '5')
      throw new XinuError('tool_failed', `the archive holds a ${describeType(type)}, which is refused`);
    const inside = stripPackage(name);
    if (inside === null) continue; // the bare `package/` dir, or an entry outside it
    // Keep only the permission bits (0o777); setuid/setgid/sticky are stripped, so an exec bit survives but no more.
    const mode = octal(header, 100, 8) & 0o777;
    entries.push({ path: inside, dir: type === '5' || name.endsWith('/'), mode, bytes: data });
  }
  return entries;
}
function describeType(type: string): string {
  if (type === '2') return 'symlink';
  if (type === '1') return 'hard link';
  if (type === '3' || type === '4') return 'device';
  return `${type.charCodeAt(0)} entry`;
}
function paxField(text: string, key: string): string | null {
  // Records are "<len> <key>=<value>\n".
  for (const line of text.split('\n')) {
    const m = /^\d+ ([^=]+)=(.*)$/.exec(line);
    if (m !== null && m[1] === key) return m[2] ?? null;
  }
  return null;
}
/** Drops npm's leading `package/` segment; null for the bare directory or anything not under it. */
function stripPackage(name: string): string | null {
  const clean = name.replace(/\/+$/, '');
  const slash = clean.indexOf('/');
  if (slash === -1) return null;
  return clean.slice(slash + 1) || null;
}

/**
 * Lays a gzipped ustar tarball straight to disk under `pkgDir` as it decompresses, holding at most one file in memory
 * (bounded by `fileCap`) rather than the whole uncompressed tree — so a large runtime no longer peaks at well over a
 * gigabyte of resident memory (LN-25). It enforces exactly the guards {@link readTarGz} does: it refuses anything but a
 * plain file or directory inside `package/`, and refuses any path that would escape `pkgDir`; it tallies size and count
 * against the install caps. The decompression streams, so a stall is bounded by the fetch's own idle timeout upstream.
 */
async function layDownTarGz(
  gz: Uint8Array,
  pkgDir: string,
  tally: { bytes: number; files: number },
  fileCap: number,
  isFlat: boolean,
): Promise<string[]> {
  const root = resolve(pkgDir);
  const written: string[] = [];
  // Chunks of decompressed tar, consumed from the front: `take(n)` copies exactly n bytes out, so no more than the
  // current file plus a chunk is ever held, and the chained views never pin the whole uncompressed stream.
  const q: Buffer[] = [];
  let qLen = 0;
  const take = (n: number): Buffer => {
    const out = Buffer.allocUnsafe(n);
    let off = 0;
    while (off < n) {
      const head = q[0] as Buffer;
      const need = n - off;
      if (head.length <= need) {
        head.copy(out, off);
        off += head.length;
        q.shift();
      } else {
        head.copy(out, off, 0, need);
        q[0] = head.subarray(need);
        off += need;
      }
    }
    qLen -= n;
    return out;
  };
  let longName: string | null = null;
  let paxPath: string | null = null;
  let pending: { size: number; dataLen: number; type: string; header: Buffer } | null = null;
  let ended = false;

  const gunzip = createGunzip();
  Readable.from([Buffer.from(gz)]).pipe(gunzip);
  try {
    for await (const chunk of gunzip as AsyncIterable<Buffer>) {
      q.push(chunk);
      qLen += chunk.length;
      for (;;) {
        if (ended) break;
        if (pending === null) {
          if (qLen < 512) break;
          const header = take(512);
          if (header.every((b) => b === 0)) {
            ended = true;
            break;
          }
          const size = octal(header, 124, 12);
          const type = String.fromCharCode(header[156] ?? 0x30);
          pending = { size, dataLen: Math.ceil(size / 512) * 512, type, header };
        }
        if (qLen < pending.dataLen) break; // wait for the whole entry's data (and its 512-padding) to arrive
        const { size, dataLen, type, header } = pending;
        const data = take(size);
        if (dataLen > size) take(dataLen - size); // discard the 512-block padding
        pending = null;
        if (type === 'L') {
          longName = data.toString('utf8').replace(/\0+$/, '');
          continue;
        }
        if (type === 'x' || type === 'g') {
          paxPath = paxField(data.toString('utf8'), 'path');
          continue;
        }
        const prefix = str(header, 345, 155);
        const raw = str(header, 0, 100);
        const name = paxPath ?? longName ?? (prefix === '' ? raw : `${prefix}/${raw}`);
        longName = null;
        paxPath = null;
        if (type !== '0' && type !== '\0' && type !== '5')
          throw new XinuError('tool_failed', `the archive holds a ${describeType(type)}, which is refused`);
        const inside = isFlat ? name.replace(/^(\.\/)+|\/+$/g, '') || null : stripPackage(name);
        if (inside === null) continue; // the bare `package/` dir, or an entry outside it
        const full = resolve(pkgDir, inside);
        if (full !== root && !full.startsWith(root + sep))
          throw new XinuError('tool_failed', `the archive tried to write outside its folder (${inside})`);
        if (type === '5' || name.endsWith('/')) {
          await mkdir(full, { recursive: true });
          continue;
        }
        if (size > fileCap)
          throw new XinuError('tool_failed', `a file in the archive is larger than the limit (${inside})`);
        tally.bytes += size;
        tally.files += 1;
        if (tally.bytes > MAX_TOTAL_BYTES || tally.files > MAX_FILES)
          throw new XinuError('tool_failed', 'the download is larger than the runtime is allowed to be');
        await mkdir(dirname(full), { recursive: true });
        await writeFile(full, data);
        // Keep the file readable and writable by us and carry only the archive's exec bit, so a 0o755 program the
        // vendor ships still starts (LN-1); never setuid/setgid/sticky or group/other write.
        await chmod(full, 0o644 | (octal(header, 100, 8) & 0o111));
        written.push(full);
      }
    }
  } finally {
    gunzip.destroy();
  }
  return written;
}

/** The outcome of an install: the version and the folder it lives in, and whether it was already there and whole. */
export interface Installed {
  version: string;
  dir: string;
  entry: string;
  already: boolean;
}

/**
 * Lays the pinned runtime down under `dataDir`, atomically. Fetches each pinned tarball through the injected `fetch`,
 * checks its sha512, and unpacks it into a fresh staging folder beside the target; only after every package is down and
 * the whole-file digests are recorded does it swap the staging folder into place with one rename. A broken or stopped
 * install leaves any working install untouched; installing again when the target is already whole does nothing.
 */
/**
 * Serializes installs in this process: three at once would race on the `rm(dir)`+`rename(staging,dir)` swap and leave
 * one with `ENOTEMPTY`, so each install waits for the one before it. A second install then sees the first's whole
 * result and returns `already` (LN-15).
 */
let installLock: Promise<void> = Promise.resolve();
function withInstallLock<T>(fn: () => Promise<T>): Promise<T> {
  const prev = installLock;
  let release!: () => void;
  installLock = new Promise<void>((r) => (release = r));
  return prev.then(fn).finally(release);
}

export function installPinned(o: {
  dataDir: string;
  fetch: FetchTarball;
  platform?: string;
  pins?: Pins;
  log?: (message: string) => void;
}): Promise<Installed> {
  return withInstallLock(() => installOne(o));
}
export const installClaude = installPinned;

async function installOne(o: {
  dataDir: string;
  fetch: FetchTarball;
  platform?: string;
  pins?: Pins;
  log?: (message: string) => void;
}): Promise<Installed> {
  const pins = o.pins ?? PINS;
  const platform = o.platform ?? thisPlatform();
  const chosen = pinsFor(platform, pins);
  const dir = versionDir(o.dataDir, pins.version, pins.runtime);
  const entry = sdkEntry(dir, pins);

  const already = await verifyInstalled({ dataDir: o.dataDir, pins, platform });
  if (already.ready) return { version: pins.version, dir, entry, already: true };

  const base = runtimeBase(o.dataDir, pins.runtime);
  await mkdir(base, { recursive: true });
  await removeStaging(base);
  const staging = join(base, `.staging-${pins.version}-${randomBytes(6).toString('hex')}`);
  try {
    const tally = { bytes: 0, files: 0 };
    const shas: Record<string, string> = {};
    const files: Record<string, FileRec> = {};
    for (const pin of chosen) {
      o.log?.(`fetching ${pin.name}@${pin.version}`);
      const bytes = await o.fetch(pin.tarball);
      checkIntegrity(pin.name, bytes, pin.integrity);
      const pkgDir = join(staging, 'node_modules', pin.name);
      const cap = pin.platform === undefined ? MAX_FILE_BYTES : MAX_PLATFORM_FILE_BYTES;
      const written = await layDownTarGz(bytes, pkgDir, tally, cap, pins.isFlat === true);
      for (const f of written) {
        const rel = relative(staging, f);
        const sha = sha256Hex(await readFile(f));
        const st = await stat(f);
        shas[rel] = sha;
        files[rel] = { sha256: sha, size: st.size, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, ino: st.ino };
      }
    }
    const digest = treeDigest(shas);
    // When the pins carry a whole-tree digest, the download must reproduce it exactly; otherwise refuse and leave the
    // working install whole (LN-14 backstop). Pins without a digest (not yet pinned from a real install) skip this.
    if (!isPinnedTree(pins, platform, digest))
      throw new XinuError('tool_failed', 'the installed tree did not match the pinned whole-tree digest');
    const manifest: Manifest = { version: pins.version, platform, digest, files };
    await writeFile(join(staging, MANIFEST), JSON.stringify(manifest));
    // Atomic swap: a half-written staging folder never becomes the live one, and the old version stays whole until here.
    await rm(dir, { recursive: true, force: true });
    await rename(staging, dir);
  } catch (e) {
    await rm(staging, { recursive: true, force: true });
    throw e;
  }
  await keepRecent(base, pins.version);
  return { version: pins.version, dir, entry, already: false };
}

/** Removes any leftover `.staging-*` folder from an install that was killed before its swap (LN-15). */
async function removeStaging(base: string): Promise<void> {
  const names = (await readdir(base, { withFileTypes: true }).catch(() => []))
    .filter((d) => d.isDirectory() && d.name.startsWith('.staging-'))
    .map((d) => d.name);
  for (const n of names) await rm(join(base, n), { recursive: true, force: true });
}

/** Keeps the version in use and the one before it; removes every older version folder. */
async function keepRecent(base: string, current: string): Promise<void> {
  const names = (await readdir(base, { withFileTypes: true }).catch(() => []))
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .map((d) => d.name);
  const others = names.filter((n) => n !== current);
  const withTime = await Promise.all(
    others.map(async (n) => ({ n, at: (await stat(join(base, n)).catch(() => null))?.mtimeMs ?? 0 })),
  );
  withTime.sort((a, b) => b.at - a.at);
  for (const { n } of withTime.slice(1)) await rm(join(base, n), { recursive: true, force: true });
}

/** Whether a runtime is installed and what is wrong when it is not: the outcome the lane start and `status` read. */
export type Ready =
  | { ready: true; version: string; dir: string; entry: string }
  | { ready: false; version: string; reason: string };

const notReady =
  (what: (runtime: string) => string) =>
  ({ version, runtime }: Pins): Ready => ({
    ready: false,
    version,
    reason: what(`the ${titleOf(runtime)} runtime`).replace('COMMAND', `\`${installCommand(runtime)}\``),
  });
const notInstalled = notReady((it) => `${it} is not installed; run COMMAND`);
const incomplete = notReady((it) => `${it} is incomplete; run COMMAND to repair it`);
const changed = notReady((it) => `a file of ${it} changed or was added; run COMMAND to repair it`);

/** Parses and validates the manifest; returns null (never throws) for a missing, truncated or malformed record. */
function manifestOf(raw: string | null): Manifest | null {
  if (raw === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isObject(parsed)) return null;
  const { version, platform, digest, files } = parsed;
  if (typeof version !== 'string' || typeof platform !== 'string' || typeof digest !== 'string') return null;
  if (!isObject(files)) return null;
  const recs: Record<string, FileRec> = {};
  for (const [k, v] of Object.entries(files)) {
    if (!isObject(v)) return null;
    const { sha256, size, mtimeMs, ctimeMs, ino } = v;
    if (
      typeof sha256 !== 'string' ||
      typeof size !== 'number' ||
      typeof mtimeMs !== 'number' ||
      typeof ctimeMs !== 'number' ||
      typeof ino !== 'number'
    )
      return null;
    recs[k] = { sha256, size, mtimeMs, ctimeMs, ino };
  }
  return { version, platform, digest, files: recs };
}

/**
 * Every plain file under `dir` as a path relative to it, the manifest apart, so an added file can be noticed (LN-14).
 * An entry that is neither a plain file nor a directory — a symlink (which `isFile()` would skip, so it could not be
 * caught by the content check), a device, a socket or a fifo — is a planted stranger: its path is returned in
 * `stranger`, and the caller treats the tree as changed (LN-26). `readdir` recursive does not follow symlinks, so a
 * symlinked directory is reported as the symlink itself, not walked into.
 */
async function listFiles(dir: string): Promise<{ files: string[]; stranger: string | null }> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => []);
  const files: string[] = [];
  for (const e of entries) {
    const rel = relative(dir, join(e.parentPath, e.name));
    if (rel === MANIFEST) continue;
    if (e.isDirectory()) continue;
    if (!e.isFile()) return { files, stranger: rel };
    files.push(rel);
  }
  return { files, stranger: null };
}

/**
 * Checks an install is present and byte-for-byte as it was laid down. A missing folder, an unreadable or truncated
 * record (never a throw, so the repair command still runs), any file whose digest changed, any file the record does not
 * list, or a tree whose whole-tree digest does not match the record — or the pinned digest when there is one — is "not
 * ready", with a plain sentence that names the repair command (LN-14).
 */
export async function verifyInstalled(o: {
  dataDir: string;
  pins?: Pins;
  platform?: string;
}): Promise<Ready> {
  const pins = o.pins ?? PINS;
  const version = pins.version;
  const dir = versionDir(o.dataDir, version, pins.runtime);
  const root = resolve(dir);
  if (!existsSync(dir)) return notInstalled(pins);
  const manifest = manifestOf(await readFile(join(dir, MANIFEST), 'utf8').catch(() => null));
  if (manifest === null) return incomplete(pins);
  // Both ways: no file may be present that the record does not list (so a planted `zod` is caught), and a non-plain
  // entry such as a symlink is refused outright (LN-26).
  const manifestNames = new Set(Object.keys(manifest.files));
  const here = await listFiles(dir);
  if (here.stranger !== null) return changed(pins);
  for (const rel of here.files) if (!manifestNames.has(rel)) return changed(pins);
  const shas: Record<string, string> = {};
  for (const [rel, rec] of Object.entries(manifest.files)) {
    const full = resolve(dir, rel);
    if (full !== root && !full.startsWith(root + sep)) return changed(pins);
    const bytes = await readFile(full).catch(() => null);
    if (bytes === null) return changed(pins);
    const sha = sha256Hex(bytes);
    if (sha !== rec.sha256) return changed(pins);
    shas[rel] = sha;
  }
  const digest = treeDigest(shas);
  if (digest !== manifest.digest) return changed(pins);
  if (!isPinnedTree(pins, o.platform ?? thisPlatform(), digest)) return changed(pins);
  return { ready: true, version, dir, entry: sdkEntry(dir, pins) };
}

/**
 * The cheap check the lane runs before each child start (LN-14): the record against the pins (OWN-8), and each file's
 * size, change time and inode against the record, with no content hashing, so it is fast on the real ~340 MB tree. A
 * changed vendor file changes its size or change time and is caught; a planted file is caught by the both-ways name
 * check. The full content digest (`verifyInstalled`) still runs at daemon start and after any change, as the strong
 * backstop.
 */
export async function checkInstalledFast(o: {
  dataDir: string;
  pins?: Pins;
  platform?: string;
}): Promise<Ready> {
  const pins = o.pins ?? PINS;
  const version = pins.version;
  const dir = versionDir(o.dataDir, version, pins.runtime);
  const root = resolve(dir);
  if (!existsSync(dir)) return notInstalled(pins);
  const manifest = manifestOf(await readFile(join(dir, MANIFEST), 'utf8').catch(() => null));
  if (manifest === null) return incomplete(pins);
  // The record has to be the one of the pinned tree, or it could vouch for files of anybody's.
  const noted = Object.fromEntries(Object.entries(manifest.files).map(([rel, rec]) => [rel, rec.sha256]));
  if (treeDigest(noted) !== manifest.digest) return changed(pins);
  if (!isPinnedTree(pins, o.platform ?? thisPlatform(), manifest.digest)) return changed(pins);
  const manifestNames = new Set(Object.keys(manifest.files));
  const here = await listFiles(dir);
  let drifted = here.stranger !== null || here.files.some((rel) => !manifestNames.has(rel));
  for (const [rel, rec] of Object.entries(manifest.files)) {
    const full = resolve(dir, rel);
    if (full !== root && !full.startsWith(root + sep)) return changed(pins);
    const st = await stat(full).catch(() => null);
    if (
      st === null ||
      st.size !== rec.size ||
      st.mtimeMs !== rec.mtimeMs ||
      st.ctimeMs !== rec.ctimeMs ||
      st.ino !== rec.ino
    ) {
      drifted = true;
      break;
    }
  }
  if (!drifted) return { ready: true, version, dir, entry: sdkEntry(dir, pins) };
  // The cheap stat check saw a difference. That can be a real tamper — but it can also be a benign stat drift (a
  // restore, a backup copy, a `touch`) that left every byte intact. Rather than force a needless reinstall on metadata
  // alone, confirm with the full content digest: if the tree still hashes exactly, only the stat fields moved, so
  // rewrite the record to the current stats and accept it; otherwise the full check's refusal stands (LN-30).
  const full = await verifyInstalled({
    dataDir: o.dataDir,
    pins,
    ...(o.platform === undefined ? {} : { platform: o.platform }),
  });
  if (!full.ready) return full;
  await rewriteStats(dir, manifest).catch(() => undefined);
  return full;
}

/**
 * After the full content check confirmed the tree is intact, bring the record's stat fields (size, modification and
 * change time, inode) up to the files' current values, so the next cheap per-start check passes without a full hash. A
 * benign restore or `touch` moved those fields; the bytes did not, so the content hashes and the whole-tree digest are
 * kept as they were (LN-30).
 */
async function rewriteStats(dir: string, manifest: Manifest): Promise<void> {
  const files: Record<string, FileRec> = {};
  for (const [rel, rec] of Object.entries(manifest.files)) {
    const st = await stat(resolve(dir, rel));
    files[rel] = { sha256: rec.sha256, size: st.size, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, ino: st.ino };
  }
  await writeFile(join(dir, MANIFEST), JSON.stringify({ ...manifest, files }));
}
