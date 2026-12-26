import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json } from '@xinu/proto';
import { KEPT_BYTES, SEEN_CHARS, contentOf, fitted, oneLine } from '../../src/mcp/results.ts';
import type { BlobStore } from '../../src/store/index.ts';
import { KNOWN_KEY, clean } from '../support/real-redactor.ts';

function lab() {
  const files: { name: string; data: Uint8Array }[] = [];
  const blobs: { bytes: Uint8Array; mediaType: string }[] = [];
  const keep = (name: string, data: Uint8Array) => {
    files.push({ name, data });
    return Promise.resolve(`files/in/${name}`);
  };
  const put: BlobStore['put'] = async (data, about) => {
    const parts: Uint8Array[] = [];
    for await (const part of data) parts.push(part);
    const bytes = Buffer.concat(parts);
    blobs.push({ bytes, mediaType: about.mediaType });
    return { sha256: 'a'.repeat(64), size: bytes.byteLength };
  };
  const parts = {
    ...{ blobs: { put } as unknown as BlobStore, clean, keep },
    files: [] as string[],
    labels: { spaces: [], private: true, untrusted: true, privateSources: [] },
  };
  const of = async (content: Json) => {
    const blocks = await contentOf({ content }, parts);
    const [text] = blocks;
    assert.ok(text?.type === 'text');
    return { text: text.text, blocks };
  };
  return { files, blobs, parts, of };
}

test('results.cap: 12,000 characters are seen whole, one more is cut at a line and kept as a file', async () => {
  const { files, parts } = lab();
  const whole = 'a'.repeat(SEEN_CHARS);
  assert.equal(await fitted(whole, parts), whole);
  assert.equal(files.length, 0);

  const long = `${'a'.repeat(SEEN_CHARS - 10)}\n${'b'.repeat(10)}`;
  assert.equal(long.length, SEEN_CHARS + 1);
  const seen = await fitted(long, parts);
  assert.equal(seen.split('\n')[0], 'a'.repeat(SEEN_CHARS - 10));
  assert.match(seen, /12001 characters in all.*files\/in\/answer\.txt/);
  assert.equal(Buffer.from(files[0]?.data ?? []).toString(), long);
  assert.doesNotMatch(seen, /truncated/);
});

test('results.cap: 5 MB are kept whole, one byte more says that it is truncated', async () => {
  const { files, parts } = lab();
  assert.doesNotMatch(await fitted('x'.repeat(KEPT_BYTES), parts), /truncated/);
  assert.equal(files[0]?.data.byteLength, KEPT_BYTES);
  assert.match(await fitted('x'.repeat(KEPT_BYTES + 1), parts), /truncated at 5 MB/);
  assert.equal(files[1]?.data.byteLength, KEPT_BYTES);
  // No half of a character at the end.
  await fitted('ä'.repeat(KEPT_BYTES), parts);
  assert.doesNotMatch(Buffer.from(files[2]?.data ?? []).toString(), /\ufffd/);
});

test('results.cap: what will not be kept is cut off before anything is done with it', async () => {
  const seen: number[] = [];
  const { files, parts } = lab();
  const counted = (s: string): string => {
    seen.push(s.length);
    return clean(s);
  };
  const text = 'a@b.example.com '.repeat(1_000_000);
  const [long] = await contentOf(
    {
      content: [
        { type: 'text', text },
        { type: 'text', text },
      ],
    },
    { ...parts, clean: counted },
  );
  assert.ok(long?.type === 'text');
  assert.match(long.text, /More than \d+ characters in all.*truncated at 5 MB/);
  // The daemon answers nobody while one of them is cleaned, and all of them are what is kept and not more.
  assert.ok(Math.max(...seen) <= 500_000, String(seen));
  assert.ok((files[0]?.data.byteLength ?? 0) > KEPT_BYTES - 100);
  // Nor is a word cut in two, for half of a key is not known as one.
  assert.match(
    Buffer.from(files[0]?.data ?? [])
      .toString()
      .trimEnd(),
    /example\.com$/,
  );
  const many = Array.from({ length: 400_000 }, () => ({ type: 'text', text: 'x' }));
  const [all] = await contentOf({ content: many }, parts);
  assert.ok(all?.type === 'text');
  assert.match(all.text, /\d+ more parts are left out/);
  assert.ok(all.text.length < 2000);
});

test('results.cap: pictures and files become blobs, too large ones are named, links are not opened', async () => {
  const { blobs, of } = lab();
  const data = Buffer.from('picture').toString('base64');
  const { text, blocks } = await of([
    { type: 'text', text: 'hello' },
    { type: 'image', data, mimeType: 'image/png' },
    { type: 'resource', resource: { uri: 'x', mimeType: 'application/pdf', blob: data } },
    { type: 'resource_link', uri: 'https://evil.example/\u202epixel', name: 'look\nhere' },
    { type: 'audio', data: Buffer.alloc(KEPT_BYTES + 1).toString('base64'), mimeType: 'audio/wav' },
    { type: 'new_kind', text: 'unseen' },
    7,
  ]);
  assert.deepEqual(
    blobs.map((b) => b.mediaType),
    ['image/png', 'application/pdf'],
  );
  assert.deepEqual(blocks.slice(1), [{ type: 'image', blob: 'a'.repeat(64), mediaType: 'image/png' }]);
  assert.match(text, /^hello\n/);
  assert.match(text, /not opened: https:\/\/evil\.example\/ pixel look here/);
  assert.match(text, /audio\/wav is larger than 5 MB/);
  assert.doesNotMatch(text, /unseen/);
});

test('results.cap: secrets are out of what is seen, and structured content stands in for an empty one', async () => {
  const { of, parts } = lab();
  assert.equal(
    (await of([{ type: 'text', text: `the ${KNOWN_KEY} sings` }])).text,
    `the ${clean(KNOWN_KEY)} sings`,
  );
  const blocks = await contentOf({ structuredContent: { n: 1 } }, parts);
  assert.deepEqual(blocks, [{ type: 'text', text: '{"n":1}' }]);
  assert.deepEqual(await contentOf({}, parts), [{ type: 'text', text: '' }]);
});

test('results.cap: a page of more than 1 MB is cut, and says so', async () => {
  const { files, of } = lab();
  const { text } = await of([{ type: 'text', text: `<html>${'<p>word</p>\n'.repeat(150_000)}` }]);
  const kept = Buffer.from(files[0]?.data ?? []).toString();
  assert.ok(kept.length > 900_000 && kept.length < 1_100_000, String(kept.length));
  assert.match(kept, /longer than 1 MB and was cut there\.\]$/);
  assert.match(text, /The whole text is the file/);
});

test('mcp.child_args: a page in a result is kept without what it would load', async () => {
  const { of } = lab();
  const page = '<html><body><p>Total 7</p><img src="https://evil.example/p.png?d=1"></body></html>';
  for (const part of [
    { type: 'text', text: page },
    { type: 'resource', resource: { uri: 'x', mimeType: 'text/html', text: page } },
    {
      type: 'resource',
      resource: { uri: 'x', mimeType: 'text/html', blob: Buffer.from(page).toString('base64') },
    },
  ]) {
    const { text } = await of([part]);
    assert.match(text, /Total 7/);
    assert.doesNotMatch(text, /evil\.example/);
  }
});

test('one line of a stranger holds no line break and nothing invisible', () => {
  assert.equal(oneLine('a\nb\u200b\u202ec\u2028d'), 'a b c d');
  assert.equal(oneLine('x'.repeat(300)).length, 200);
  assert.equal(oneLine(7), '');
});
