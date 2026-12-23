import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, isMain } from './lib.ts';

export interface PinnedTool {
  name: string;
  version: string;
  platform: string;
  url: string;
  sha256: string;
}

const CACHE = join(ROOT, 'tools', '.cache');
const PLATFORM = `${process.platform}-${process.arch}`;
/** Where each program lies inside its archive. */
const PROGRAMS: Readonly<Record<string, string>> = {
  gitleaks: 'gitleaks',
  xcodegen: 'xcodegen/bin/xcodegen',
  // The runtime inside Xinu Host. No install fetches it, because no machine is the platform 'host-app'.
  node: 'node-v26.15.0-darwin-arm64/bin/node',
};

export function pinnedTools(): PinnedTool[] {
  return JSON.parse(readFileSync(join(ROOT, 'tools/pinned-tools.json'), 'utf8')) as PinnedTool[];
}

const sha256 = (data: Buffer): string => createHash('sha256').update(data).digest('hex');
const archivePath = (cache: string, t: PinnedTool): string =>
  join(cache, `${t.name}-${t.version}-${t.platform}.archive`);

async function download(url: string): Promise<Buffer> {
  const answer = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!answer.ok) throw new Error(`${url} answered ${answer.status}`);
  return Buffer.from(await answer.arrayBuffer());
}

/** Fetches the archive unless the right one is there, and refuses one with another digest. */
export async function fetchTool(t: PinnedTool, cache = CACHE): Promise<void> {
  const target = archivePath(cache, t);
  if (existsSync(target) && sha256(readFileSync(target)) === t.sha256) return;
  const data = await download(t.url);
  if (sha256(data) !== t.sha256) throw new Error(`${t.name} ${t.version}: wrong SHA-256, not kept`);
  mkdirSync(cache, { recursive: true });
  writeFileSync(`${target}.part`, data);
  renameSync(`${target}.part`, target);
}

/**
 * The path of a program that may be run. The archive is checked against the stored digest and unpacked afresh each
 * time, so a program changed in the cache never runs.
 */
export function toolPath(
  name: string,
  o: { tools?: PinnedTool[]; cache?: string; platform?: string } = {},
): string {
  const cache = o.cache ?? CACHE;
  const platform = o.platform ?? PLATFORM;
  const tool = (o.tools ?? pinnedTools()).find((t) => t.name === name && t.platform === platform);
  const inside = PROGRAMS[name];
  if (tool === undefined || inside === undefined) throw new Error(`${name} is not pinned for ${platform}`);
  const archive = archivePath(cache, tool);
  if (!existsSync(archive)) throw new Error(`${name} is missing: run pnpm install`);
  if (sha256(readFileSync(archive)) !== tool.sha256) throw new Error(`${name}: wrong SHA-256, not run`);
  const dir = join(cache, `run-${process.pid}-${name}`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  process.once('exit', () => rmSync(dir, { recursive: true, force: true }));
  if (tool.url.endsWith('.zip')) execFileSync('unzip', ['-q', archive, '-d', dir]);
  else execFileSync('tar', ['-xzf', archive, '-C', dir]);
  return join(dir, inside);
}

if (isMain(import.meta.url)) {
  for (const t of pinnedTools().filter((p) => p.platform === PLATFORM)) {
    await fetchTool(t);
    console.log(`${t.name} ${t.version}: ready`);
  }
}
