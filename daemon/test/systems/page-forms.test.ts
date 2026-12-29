import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateSync } from 'node:zlib';
import type { Json, JsonObject } from '@xinu/proto';
import { StepFailed } from '../../src/systems/failed.ts';
import { readDraft } from '../../src/systems/manifest.ts';
import { readPagesOf } from '../../src/systems/pages.ts';
import { PICTURE_BYTES, pngFault } from '../../src/systems/png.ts';
import { omit } from '../../src/views/rows.ts';
import { chunkOf, pngOf } from '../support/picture.ts';
import { byHand } from './samples.ts';

const why = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    if (e instanceof StepFailed) return `${e.reason}: ${e.message}`;
    throw e;
  }
  return 'taken';
};

test('page.no_outside: a picture is known by its bytes, and one with an address in it is none', () => {
  const good = pngOf(3, 2);
  assert.equal(pngFault(good), null);
  /** Right behind the head, where a program for pictures writes its words. */
  const withPart = (type: string, data: Buffer): Buffer =>
    Buffer.concat([good.subarray(0, 33), chunkOf(type, data), good.subarray(33)]);
  const text = (s: string): Buffer => Buffer.from(s, 'latin1');
  assert.equal(pngFault(withPart('tEXt', text('Title\0A map of my runs'))), null);
  const wrong: [string, Buffer, RegExp][] = [
    ['a page', Buffer.from('<html></html>'), /no whole PNG/],
    ['cut', good.subarray(0, -5), /no whole PNG/],
    ['more behind it', Buffer.concat([good, Buffer.from('x')]), /no whole PNG/],
    ['a second head', withPart('IHDR', good.subarray(16, 29)), /no whole PNG/],
    ['an address', withPart('tEXt', text('Comment\0see https://example.net/x')), /has an address/],
    [
      'a packed one',
      withPart('zTXt', Buffer.concat([text('C\0\0'), deflateSync(text('www.example.net'))])),
      /has an address/,
    ],
    [
      'an international one',
      withPart('iTXt', Buffer.concat([text('C\0\x01\0en\0\0'), deflateSync(text('mailto:a@example.net'))])),
      /has an address/,
    ],
    ['its name', withPart('tEXt', text('https://example.net\0x')), /has an address/],
    ['unreadable words', withPart('zTXt', text('C\0\0no')), /cannot be read/],
    ['another part', withPart('eXIf', text('https://example.net')), /"eXIf" that is not for drawing/],
    ['another size', pngOf(3, 2, { width: 3000, height: 1000 }), /another size/],
    ['a huge one', pngOf(1, 1, { width: 5000, height: 1 }), /4096 points on a side/],
    ['a large one', pngOf(1, 1, { width: 4000, height: 4000 }), /4 million points/],
    ['a heavy one', Buffer.alloc(PICTURE_BYTES + 1), /larger than 2 MB/],
  ];
  for (const [name, bytes, what] of wrong) assert.match(pngFault(bytes) ?? 'taken', what, name);
});

const s = byHand("gives({ result: 'nothing' });", {
  pages: [{ name: 'log', title: 'Log', step: 'count' }],
});
const [count = {}] = s.manifest['steps'] as JsonObject[];
const { system } = readDraft(
  {
    ...{ space: 'personal', runtime: { language: 'js' }, inputs: [], ...s.manifest },
    steps: [count, { ...count, name: 'add', trigger: { kind: 'form', page: 'log', form: 'send' } }],
  },
  s.files,
);
const step = system.steps[0] ?? assert.fail();
const read = (
  page: unknown,
  o: { name?: string; named?: string[]; pictures?: Record<string, Buffer> } = {},
) =>
  readPagesOf(
    {
      pages: { [o.name ?? 'log']: typeof page === 'string' ? page : JSON.stringify(page) },
      pictures: o.pictures ?? {},
    },
    o.named ?? [],
    { system, step, now: Date.UTC(2026, 0, 5), zone: 'Europe/Berlin', clean: (v: Json) => v },
  );
const send = { id: 'send', label: 'Add', does: { step: 'add' } };
const text = (id: string): JsonObject => ({ type: 'text', id, text: 'x' });
const view = (more: JsonObject = {}): JsonObject => ({
  title: 'Log',
  blocks: [text('a'), { type: 'button', id: 'b', action: 'send' }],
  actions: [send],
  ...more,
});

test('page.schema: a page is a view of the kit with the steps of its own system, or it is none', () => {
  assert.equal(
    why(() => read(view())),
    'taken',
  );
  assert.equal(
    read(omit(view(), 'title'))[0]?.view.title,
    'Log',
    'without a title it has that of the manifest',
  );
  const wrong: [string, unknown, RegExp][] = [
    ['no JSON', 'x', /no JSON/],
    ['a list', [], /is no view/],
    ['a source', view({ sources: [{ id: 'a', name: 'calendar' }] }), /has no "sources"/],
    ['a ready one', view({ ready: 'usage' }), /has no "ready"/],
    ['a question', view({ actions: [send, { id: 'q', label: 'Q', does: { ask: 'What?' } }] }), /asks a bot/],
    ['another step', view({ actions: [send, { id: 'q', label: 'Q', does: { step: 'none' } }] }), /bad_page/],
    [
      'the step of another button',
      view({ actions: [send, { id: 'q', label: 'Q', does: { step: 'add' } }] }),
      /waits for no such tap/,
    ],
    ['without its form', view({ actions: [], blocks: [text('a')] }), /has no action "send"/],
    ['an id of ours', view({ blocks: [text('sys_top')] }), /does not begin with sys_/],
    ['too many', view({ blocks: Array.from({ length: 39 }, (_, i) => text(`t${i}`)) }), /more than 38/],
    [
      'an address as a picture',
      view({
        blocks: [{ type: 'media', id: 'm', kind: 'one', pictures: [{ blob: 'https://example.net/a.png' }] }],
      }),
      /bad_picture: .*drew no out/,
    ],
    [
      'the digest of another picture',
      view({ blocks: [{ type: 'media', id: 'm', kind: 'one', pictures: [{ blob: 'a'.repeat(64) }] }] }),
      /bad_picture: .*drew no out/,
    ],
  ];
  for (const [name, page, what] of wrong)
    assert.match(
      why(() => read(page)),
      what,
      name,
    );
  assert.match(
    why(() => read(view(), { name: 'other' })),
    /no page "other"/,
  );
  assert.match(
    why(() => read(view(), { named: ['log', 'weeks'] })),
    /no out\/pages\/weeks\.json/,
  );
  // A button may start a step that waits for a hand.
  const byHandToo = view({ actions: [send, { id: 'now', label: 'Now', does: { step: 'count' } }] });
  assert.equal(
    why(() => read(byHandToo)),
    'taken',
  );
  const pictures = { 'map.png': pngOf(2, 2) };
  const drawn = view({
    blocks: [
      text('a'),
      { type: 'media', id: 'm', kind: 'one', pictures: [{ blob: 'map.png', alt: 'A map' }] },
    ],
  });
  const [made] = read(drawn, { pictures });
  assert.equal(made?.pictures.length, 1);
  assert.ok(JSON.stringify(made.view).includes(made.pictures[0]?.sha256 ?? 'none'));
});
