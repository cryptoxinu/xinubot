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
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { gunzipSync } from 'node:zlib';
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
  main: string;
  registry: string;
  packages: Pin[];
}

export const PINS = bundled as Pins;

/** Fetches one tarball by its pinned URL and gives its bytes. The daemon backs this with the guarded egress. */
export type FetchTarball = (url: string) => Promise<Uint8Array>;

/** Bounds on an archive, so a crafted or broken tarball cannot fill the disk. */
const MAX_FILE_BYTES = 64 * 1024 * 1024;
const MAX_TOTAL_BYTES = 1024 * 1024 * 1024;
const MAX_FILES = 40_000;

/** The command the owner runs to set the runtime up, named in every "not ready" sentence. */
export const INSTALL_COMMAND = 'xinu runtime install claude';

/** This Mac as the pin file names a platform: `${platform}-${arch}`, e.g. `darwin-arm64`. */
export function thisPlatform(): string {
  return `${process.platform}-${process.arch}`;
}

/** Where a given version of the runtime is laid down, under the installation's data folder. */
export function versionDir(dataDir: string, version: string): string {
  return join(dataDir, 'runtimes', 'claude', version);
}
function runtimeBase(dataDir: string): string {
  return join(dataDir, 'runtimes', 'claude');
}
/** The SDK entry to import, inside an installed version folder. */
export function sdkEntry(dir: string, pins: Pins = PINS): string {
  return join(dir, 'node_modules', pins.package, pins.main);
}

/** The pins this Mac needs: every shared package plus the one platform binary for `platform`. */
export function pinsFor(platform: string, pins: Pins = PINS): Pin[] {
  const shared = pins.packages.filter((p) => p.platform === undefined);
  const mine = pins.packages.filter((p) => p.platform === platform);
  if (mine.length === 0)
    throw new XinuError(
      'unsupported',
      `the Claude runtime is not pinned for this platform (${platform}); only ${supported(pins).join(', ')} are`,
    );
  return [...shared, ...mine];
}
function supported(pins: Pins): string[] {
  return [...new Set(pins.packages.flatMap((p) => (p.platform === undefined ? [] : [p.platform])))].sort();
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** The record written beside an install: the version, the platform, and the sha256 of every laid-down file. */
interface Manifest {
  version: string;
  platform: string;
  files: Record<string, string>;
}
const MANIFEST = 'xinu-install.json';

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

/** One entry read from a tarball: a path inside the package, whether it is a directory, and the file's bytes. */
interface Entry {
  path: string;
  dir: boolean;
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
 * the archive is rejected, never followed).
 */
export function readTarGz(gz: Uint8Array): Entry[] {
  const tar = gunzipSync(gz);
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
    entries.push({ path: inside, dir: type === '5' || name.endsWith('/'), bytes: data });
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

/** Writes one package's entries under `pkgDir`, refusing any path that would escape it, and tallies size and count. */
async function layDown(
  pkgDir: string,
  entries: Entry[],
  tally: { bytes: number; files: number },
): Promise<string[]> {
  const root = resolve(pkgDir);
  const written: string[] = [];
  for (const e of entries) {
    const full = resolve(pkgDir, e.path);
    if (full !== root && !full.startsWith(root + sep))
      throw new XinuError('tool_failed', `the archive tried to write outside its folder (${e.path})`);
    if (e.dir) {
      await mkdir(full, { recursive: true });
      continue;
    }
    if (e.bytes.length > MAX_FILE_BYTES)
      throw new XinuError('tool_failed', `a file in the archive is larger than the limit (${e.path})`);
    tally.bytes += e.bytes.length;
    tally.files += 1;
    if (tally.bytes > MAX_TOTAL_BYTES || tally.files > MAX_FILES)
      throw new XinuError('tool_failed', 'the download is larger than the runtime is allowed to be');
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, e.bytes);
    written.push(full);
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
export async function installClaude(o: {
  dataDir: string;
  fetch: FetchTarball;
  platform?: string;
  pins?: Pins;
  log?: (message: string) => void;
}): Promise<Installed> {
  const pins = o.pins ?? PINS;
  const platform = o.platform ?? thisPlatform();
  const chosen = pinsFor(platform, pins);
  const dir = versionDir(o.dataDir, pins.version);
  const entry = sdkEntry(dir, pins);

  const already = await verifyInstalled({ dataDir: o.dataDir, pins, platform });
  if (already.ready) return { version: pins.version, dir, entry, already: true };

  const base = runtimeBase(o.dataDir);
  await mkdir(base, { recursive: true });
  const staging = join(base, `.staging-${pins.version}-${randomBytes(6).toString('hex')}`);
  await rm(staging, { recursive: true, force: true });
  try {
    const tally = { bytes: 0, files: 0 };
    const files: Record<string, string> = {};
    for (const pin of chosen) {
      o.log?.(`fetching ${pin.name}@${pin.version}`);
      const bytes = await o.fetch(pin.tarball);
      checkIntegrity(pin.name, bytes, pin.integrity);
      const pkgDir = join(staging, 'node_modules', pin.name);
      const written = await layDown(pkgDir, readTarGz(bytes), tally);
      for (const f of written) files[f.slice(staging.length + 1)] = sha256Hex(await readFile(f));
    }
    const manifest: Manifest = { version: pins.version, platform, files };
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

/**
 * Checks an install is present and byte-for-byte as it was laid down. A missing folder, a missing record or any file
 * whose digest has changed is "not ready", with a plain sentence that names the repair command.
 */
export async function verifyInstalled(o: {
  dataDir: string;
  pins?: Pins;
  platform?: string;
}): Promise<Ready> {
  const pins = o.pins ?? PINS;
  const version = pins.version;
  const dir = versionDir(o.dataDir, version);
  if (!existsSync(dir))
    return {
      ready: false,
      version,
      reason: `the Claude runtime is not installed; run \`${INSTALL_COMMAND}\``,
    };
  const raw = await readFile(join(dir, MANIFEST), 'utf8').catch(() => null);
  const parsed: unknown = raw === null ? null : JSON.parse(raw);
  if (!isObject(parsed) || !isObject(parsed['files']))
    return {
      ready: false,
      version,
      reason: `the Claude runtime is incomplete; run \`${INSTALL_COMMAND}\` to repair it`,
    };
  const files = parsed['files'];
  for (const [rel, want] of Object.entries(files)) {
    const bytes = await readFile(join(dir, rel)).catch(() => null);
    if (bytes === null || sha256Hex(bytes) !== want)
      return {
        ready: false,
        version,
        reason: `a file of the Claude runtime changed; run \`${INSTALL_COMMAND}\` to repair it`,
      };
  }
  return { ready: true, version, dir, entry: sdkEntry(dir, pins) };
}
