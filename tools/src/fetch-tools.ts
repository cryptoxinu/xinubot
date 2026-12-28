import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { ROOT, isMain } from './lib.ts';

export interface PinnedTool {
  name: string;
  version: string;
  platform: string;
  url: string;
  sha256: string;
  /** On this day its maker marked every release at GitHub as a first try. The monthly look then counts them (L95, rule 39). */
  allMarkedFirstTry?: string;
  /** A newer one is not taken on purpose: why, and the day on which somebody last looked whether that still holds. */
  held?: { why: string; looked: string };
}

const CACHE = join(ROOT, 'tools', '.cache');
const PLATFORM = `${process.platform}-${process.arch}`;
/** Where each program lies inside its archive. */
const PROGRAMS: Readonly<Record<string, string>> = {
  gitleaks: 'gitleaks',
  xcodegen: 'xcodegen/bin/xcodegen',
  // The runtime inside Xinu Host. No install fetches it, because no machine is the platform 'host-app'.
  node: 'node-v26.15.0-darwin-arm64/bin/node',
  'llama-server': 'llama-b10090/llama-server',
  gh: 'gh_2.108.0_macOS_arm64/bin/gh',
};

export function pinnedTools(): PinnedTool[] {
  return JSON.parse(readFileSync(join(ROOT, 'tools/pinned-tools.json'), 'utf8')) as PinnedTool[];
}

const sha256 = (data: Buffer): string => createHash('sha256').update(data).digest('hex');
const archivePath = (cache: string, t: PinnedTool): string =>
  join(cache, `${t.name}-${t.version}-${t.platform}.archive`);

/** Seconds between the tries of one download. A server that is asked too often says 403 or 429 for a while. */
const WAITS = [2, 5, 15, 30];

/** One try: the file, or what went wrong and whether it may go well a little later. */
async function download(url: string): Promise<{ data: Buffer } | { wrong: string; again: boolean }> {
  try {
    const answer = await fetch(url, { signal: AbortSignal.timeout(120_000) });
    if (answer.ok) return { data: Buffer.from(await answer.arrayBuffer()) };
    await answer.body?.cancel();
    const { status } = answer;
    return { wrong: `${url} answered ${status}`, again: [403, 408, 429].includes(status) || status >= 500 };
  } catch (error) {
    return { wrong: `${url}: ${error instanceof Error ? error.message : String(error)}`, again: true };
  }
}

/**
 * Fetches the archive unless the right one is there. A server that does not answer is asked again; a file with another
 * digest is refused at once.
 */
export async function fetchTool(
  t: PinnedTool,
  cache = CACHE,
  waits: readonly number[] = WAITS,
): Promise<void> {
  const target = archivePath(cache, t);
  if (existsSync(target) && sha256(readFileSync(target)) === t.sha256) return;
  let got = await download(t.url);
  for (const seconds of waits) {
    if ('data' in got || !got.again) break;
    console.warn(`${got.wrong}; asked again in ${seconds} seconds`);
    await sleep(seconds * 1000);
    got = await download(t.url);
  }
  if (!('data' in got)) throw new Error(got.wrong);
  const { data } = got;
  if (sha256(data) !== t.sha256) throw new Error(`${t.name} ${t.version}: wrong SHA-256, not kept`);
  mkdirSync(cache, { recursive: true });
  writeFileSync(`${target}.part`, data);
  renameSync(`${target}.part`, target);
}

export interface Pins {
  tools?: PinnedTool[];
  cache?: string;
  platform?: string;
}

/** What was fetched under this name, looked at again: a file changed in the cache is never used. */
function fetched(name: string, o: Pins): { tool: PinnedTool; file: string; cache: string } {
  const cache = o.cache ?? CACHE;
  const platform = o.platform ?? PLATFORM;
  const tool = (o.tools ?? pinnedTools()).find((t) => t.name === name && t.platform === platform);
  if (tool === undefined) throw new Error(`${name} is not pinned for ${platform}`);
  const file = archivePath(cache, tool);
  if (!existsSync(file)) throw new Error(`${name} is missing: run pnpm install`);
  if (sha256(readFileSync(file)) !== tool.sha256) throw new Error(`${name}: wrong SHA-256, not run`);
  return { tool, file, cache };
}

/** A file that is pinned as it is, such as a model, and no archive. */
export const pinnedFile = (name: string, o: Pins = {}): string => fetched(name, o).file;

/**
 * The path of a program that may be run. The archive is checked against the stored digest and unpacked afresh each
 * time, so a program changed in the cache never runs.
 */
export function toolPath(name: string, o: Pins = {}): string {
  const inside = PROGRAMS[name];
  if (inside === undefined) throw new Error(`${name} is not pinned as a program`);
  const { tool, file, cache } = fetched(name, o);
  const dir = join(cache, `run-${process.pid}-${name}`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  process.once('exit', () => rmSync(dir, { recursive: true, force: true }));
  if (tool.url.endsWith('.zip')) execFileSync('unzip', ['-q', file, '-d', dir]);
  else execFileSync('tar', ['-xzf', file, '-C', dir]);
  return join(dir, inside);
}

if (isMain(import.meta.url)) {
  for (const t of pinnedTools().filter((p) => p.platform === PLATFORM)) {
    await fetchTool(t);
    console.log(`${t.name} ${t.version}: ready`);
  }
}
