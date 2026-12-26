import assert from 'node:assert/strict';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ROOT } from '../../src/lib.ts';
import { LOOKS, draw, shots } from '../../src/mac-screens.ts';
import { gather } from '../../src/pictures.ts';
import { scratchDir } from '../helpers.ts';

const SHOT = { args: ['-textSize', '1'], env: { XINU_DEMO: 'empty' } };

test('mac-screens: every page has a file of its own, in light and dark', () => {
  const files = shots().map((shot) => shot.file);
  assert.equal(new Set(files).size, files.length);
  assert.equal(new Set(LOOKS.map((look) => look.page)).size, LOOKS.length);
  assert.deepEqual(
    shots([{ page: 'inbox', scene: 'talks', sizes: ['usual', 'largest'] }]).map((shot) => [
      shot.file,
      shot.args[1],
      shot.env['XINU_DARK'],
    ]),
    [
      ['XinuMac/inbox/mac-usual-light.png', '1', '0'],
      ['XinuMac/inbox/mac-usual-dark.png', '1', '1'],
      ['XinuMac/inbox/mac-largest-light.png', '2', '0'],
      ['XinuMac/inbox/mac-largest-dark.png', '2', '1'],
    ],
  );
});

test('mac-screens: the app knows every variable, place and scene that it is asked for', () => {
  const swift = (path: string): string => readFileSync(join(ROOT, path), 'utf8');
  const start =
    swift('apps/mac-client/App/DemoStart.swift') + swift('apps/mac-client/App/WindowPicture.swift');
  for (const name of new Set(shots().flatMap((shot) => Object.keys(shot.env))))
    assert.match(start, new RegExp(`environment\\["${name}"\\]`), name);
  const demo = 'apps/shared/Packages/XinuFeatures/Demo';
  const places = swift(`${demo}/DemoScreens.swift`);
  const scenes = ['Demo', 'DemoScenes', 'DemoScreens']
    .map((file) => swift(`${demo}/${file}.swift`))
    .join('\n');
  for (const { place, scene, trouble } of LOOKS) {
    // The two lists with an item beside them are found by the name of their screen.
    const first = place?.split('.')[0];
    if (first !== undefined && !['vault', 'can-do'].includes(first))
      assert.match(places, new RegExp(`case \\("${first}", `), first);
    // Any other name gives an ordinary morning, and "work" is the one that is meant so.
    const name = scene.replace(/^scene\.(mac\.)?/, '');
    // Behind a dot stands what is another about it, as in "house.away".
    if (name !== 'work' && !scene.startsWith('cards.'))
      for (const part of name.split('.')) assert.match(scenes, new RegExp(`"${part}"`), scene);
    if (trouble !== undefined) assert.match(scenes, new RegExp(`"${trouble}": \\.`), trouble);
  }
});

test('mac-screens: what the app did not draw is tried again and then named', async (t) => {
  const home = scratchDir(t);
  const app = join(home, 'app');
  // Draws the first page at once, the second only when it is asked again, and the third never.
  const script = `#!/bin/sh
case "$XINU_PICTURE" in
  *first*) echo "$XINU_DEMO $*" > "$XINU_PICTURE" ;;
  *second*) if [ -e "$XINU_PICTURE.once" ]; then echo two > "$XINU_PICTURE"; else : > "$XINU_PICTURE.once"; fi ;;
esac
exit 1
`;
  writeFileSync(app, script);
  chmodSync(app, 0o755);
  const look = join(home, 'look');
  const file = (page: string): string => `XinuMac/${page}/mac-usual-dark.png`;
  const wanted = ['first', 'second', 'third'].map((page) => ({ ...SHOT, file: file(page) }));
  assert.deepEqual(await draw(app, join(look, 'screen'), wanted, 2), [file('third')]);
  assert.equal(readFileSync(join(look, 'screen', file('first')), 'utf8'), 'empty -textSize 1\n');

  const out = join(home, 'out');
  assert.deepEqual(gather(home, { look, screens: join(home, 'none') }, out, 'mac-client'), [
    { page: 'XinuMac/first', file: 'mac-usual-dark.png', state: 'screen' },
    { page: 'XinuMac/second', file: 'mac-usual-dark.png', state: 'screen' },
  ]);
  assert.equal(readFileSync(join(out, file('second')), 'utf8'), 'two\n');
});
