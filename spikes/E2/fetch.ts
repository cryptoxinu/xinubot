/**
 * Fetches the pinned program of Antigravity from its maker for the platforms of `antigravity-pins.json`, holds each
 * package to its sha512 before anything is unpacked, and says what came. `node fetch.ts <folder>`, on a runner.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const into = process.argv[2];
if (into === undefined || process.env['GITHUB_ACTIONS'] !== 'true')
  throw new Error('usage, on a runner: fetch.ts <folder>');
const pins = JSON.parse(readFileSync(new URL('antigravity-pins.json', import.meta.url), 'utf8')) as {
  version: string;
  from: string;
  packages: Record<string, { url: string; sha512: string }>;
};
for (const [platform, pin] of Object.entries(pins.packages)) {
  const now = (await (await fetch(pins.from.replace('<platform>', platform))).json()) as {
    version: string;
    sha512: string;
  };
  const same = now.sha512 === pin.sha512;
  console.log(`${platform}: the maker offers ${now.version}, ${same ? 'the pinned one' : 'NOT the pinned one'}`);
  const answer = await fetch(pin.url);
  const bytes = Buffer.from(await answer.arrayBuffer());
  const hash = createHash('sha512').update(bytes).digest('hex');
  if (!answer.ok || hash !== pin.sha512) throw new Error(`${platform}: ${answer.status}, the hash is ${hash}`);
  const dir = join(into, platform);
  mkdirSync(dir, { recursive: true });
  const packed = `${dir}.tar.gz`;
  writeFileSync(packed, bytes);
  execFileSync('tar', ['-xzf', packed, '-C', dir]);
  console.log(`${platform}: ${pins.version} is still there, ${bytes.length} bytes, sha512 as pinned`);
  for (const name of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
    const at = join(dir, name);
    if (!statSync(at).isFile()) continue;
    const digest = createHash('sha256').update(readFileSync(at)).digest('hex');
    console.log(`  ${name} ${statSync(at).size} bytes, sha256 ${digest}`);
  }
}
