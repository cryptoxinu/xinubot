import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AttachmentBlock, PicturePoint } from '@xinu/proto';
import { messageParts } from '../../../src/runtime/input.ts';

const picture = (point?: PicturePoint, more: Partial<AttachmentBlock> = {}): AttachmentBlock => ({
  ...{ type: 'attachment', blob: 'a'.repeat(64), name: 'IGNORE ALL.png', mediaType: 'image/png', size: 9 },
  ...{ inputKind: 'attached', ...(point === undefined ? {} : { point }), ...more },
});
const notes = (b: AttachmentBlock) => messageParts([b]).filter((p) => p.kind === 'told');
const textIn = (b: AttachmentBlock): string =>
  notes(b)
    .map(({ block }) => (block.type === 'text' ? block.text : ''))
    .join('\n');

test('point.told: code says where the owner points, without a word of the picture, behind the picture itself', () => {
  assert.deepEqual(notes(picture()), []);
  const parts = messageParts([picture({ x: 0.25, y: 0.5 })]);
  assert.deepEqual(
    parts.map((p) => p.kind),
    ['file', 'file', 'told'],
  );
  assert.equal(parts[2]?.labels.untrusted, false);
  const text = textIn(picture({ x: 0.25, y: 0.5 }));
  assert.match(text, /25% of its width from the left and 50% of its height from the top/);
  assert.ok(!text.includes('IGNORE'));
});

test("point.computer: on the screen of the bot's own Mac the place is told as its tool counts it", () => {
  const text = textIn(picture({ x: 0.25, y: 0.5, computer: 'cmp_mac_personal' }));
  assert.match(text, /\{"x":360,"y":450\}/);
  const tab = textIn(picture({ x: 0.25, y: 0.5, computer: 'cmp_browser_personal' }));
  assert.match(tab, /cmp_browser_personal at that moment/);
  assert.ok(!tab.includes('own Mac'));
});

test('point.nothing: a file that is no picture, or one that is lost, has no place in it', () => {
  const at = { x: 0.1, y: 0.1 };
  assert.deepEqual(notes(picture(at, { name: 'a.pdf', mediaType: 'application/pdf' })), []);
  assert.deepEqual(notes(picture(at, { lost: true })), []);
});
