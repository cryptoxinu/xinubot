import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import { ROOT } from '../../src/lib.ts';

interface Entry {
  filename: string;
  size: string;
  scale?: string;
  appearances?: { value: string }[];
}

const PHONE = 'apps/ios/App/Assets.xcassets/AppIcon.appiconset';
const WATCH = 'apps/ios/Watch/Assets.xcassets/AppIcon.appiconset';
const MAC = 'apps/shared/Icon/Mac.xcassets/AppIcon.appiconset';
const entries = (set: string): Entry[] =>
  (JSON.parse(readFileSync(join(ROOT, set, 'Contents.json'), 'utf8')) as { images: Entry[] }).images;

/** The first chunk of a PNG says its size and whether it can be transparent (colour type 6). */
function picture(set: string, name: string): { width: number; height: number; transparent: boolean } {
  const png = readFileSync(join(ROOT, set, name));
  assert.equal(png.toString('latin1', 1, 4), 'PNG', name);
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20), transparent: png[25] === 6 };
}

test('icon.phone: light, dark and tinted at 1024, and Apple finds no alpha channel in the first', () => {
  const found = entries(PHONE).map((e) => [e.appearances?.[0]?.value ?? 'light', picture(PHONE, e.filename)]);
  const at = (transparent: boolean): object => ({ width: 1024, height: 1024, transparent });
  assert.deepEqual(found, [
    ['light', at(false)],
    ['dark', at(true)],
    ['tinted', at(false)],
  ]);
});

test('icon.watch: the light one of the phone, as the system cuts it round itself', () => {
  assert.deepEqual(
    entries(WATCH).map((e) => e.filename),
    ['light.png'],
  );
  const bytes = [WATCH, PHONE].map((set) => readFileSync(join(ROOT, set, 'light.png')));
  assert.ok(bytes[0]?.equals(bytes[1] ?? Buffer.alloc(0)));
});

test('icon.mac: every size that macOS asks for, each picture as large as it says', () => {
  const found = entries(MAC).map((e) => {
    const pixels = parseInt(e.size, 10) * parseInt(e.scale ?? '1', 10);
    const { width, height } = picture(MAC, e.filename);
    assert.deepEqual([width, height], [pixels, pixels], e.filename);
    return `${e.size}@${e.scale}`;
  });
  const sizes = [16, 32, 128, 256, 512];
  assert.deepEqual(
    found,
    sizes.flatMap((s) => [`${s}x${s}@1x`, `${s}x${s}@2x`]),
  );
});

test('icon: no picture lies there unused', () => {
  for (const set of [PHONE, WATCH, MAC]) {
    const used = new Set(['Contents.json', ...entries(set).map((e) => e.filename)]);
    assert.deepEqual(new Set(readdirSync(join(ROOT, set))), used);
  }
});

test('icon: each app is built with it', () => {
  const target = (project: string, name: string): { sources: string[]; icon: unknown } => {
    const { targets } = parse(readFileSync(join(ROOT, project), 'utf8')) as {
      targets: Record<string, { sources: string[]; settings: { base: Record<string, unknown> } }>;
    };
    const one = targets[name];
    assert.ok(one, name);
    return { sources: one.sources, icon: one.settings.base['ASSETCATALOG_COMPILER_APPICON_NAME'] };
  };
  const phone = target('apps/ios/project.yml', 'XinuPhone');
  assert.equal(phone.icon, 'AppIcon');
  assert.ok(phone.sources.includes('App'));
  const watch = target('apps/ios/watch.yml', 'XinuWatch');
  assert.equal(watch.icon, 'AppIcon');
  assert.ok(watch.sources.includes('Watch'));
  const host = target('apps/mac/project.yml', 'XinuHost');
  assert.equal(host.icon, 'AppIcon');
  assert.ok(host.sources.includes('../shared/Icon/Mac.xcassets'));
});
