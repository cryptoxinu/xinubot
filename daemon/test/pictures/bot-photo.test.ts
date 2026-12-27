import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { sha256Hex } from '@xinu/proto/signing';
import { Files } from '../../src/gateway/files.ts';
import { settle } from '../support/fake-clock.ts';
import { until } from '../support/scripted-client.ts';
import { copyOf } from './support/eyes.ts';
import { leftOver, pictureDaemon } from './support/whole.ts';

test('pictures.photo: two previews share one JPEG and the model waits for its cleanup', async (t) => {
  const d = await pictureDaemon(t, []);
  const { bytes, blob } = d.eyes.picture({ text: 'A tree' });
  const upload = await d.phone.raw('POST', '/blobs', new Uint8Array(bytes), {
    headers: { 'content-type': 'image/png' },
  });
  assert.equal(upload.body['sha256'], blob);
  const jpeg = copyOf(blob);
  const sha256 = sha256Hex(jpeg);
  const path = join(d.eyes.folder, `.up-media-${sha256}`);
  const blobs = d.host.port('blobs');
  const put = blobs.put.bind(blobs);
  const opened = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  t.mock.method(blobs, 'put', async (...args: Parameters<typeof put>) => {
    if (args[1].mediaType === 'image/jpeg') {
      opened.resolve();
      await release.promise;
    }
    return put(...args);
  });
  const preview = () => d.phone.change('POST', '/bot-pictures', { blob });
  const first = preview();
  assert.equal(await Promise.race([opened.promise, first]), undefined, 'the JPEG is open');
  // The helper has returned, but the daemon still has the first JPEG open.
  const checked = t.mock.method(Files.prototype, 'uploadType');
  const present: boolean[] = [];
  d.eyes.before = ({ method }) => {
    if (method === 'convert') present.push(existsSync(path));
  };
  const whileOpen = async () => {
    try {
      await until(() => checked.mock.callCount() > 0, 'the second preview checks its upload');
      await settle();
      return [...d.eyes.calls];
    } finally {
      release.resolve();
    }
  };
  const [a, b, model, calls] = await Promise.all([
    first,
    preview(),
    d.host.port('pictures').modelCopy(blob),
    whileOpen(),
  ]);
  assert.deepEqual(calls, [`convert ${blob.slice(0, 6)} 0`]);
  assert.deepEqual(present, [false], 'the first JPEG is gone before the model copy begins');
  assert.deepEqual(a, { sha256, size: jpeg.length });
  assert.deepEqual(b, a);
  assert.equal(model.blob, sha256);
  assert.deepEqual(
    d.mac.calls.filter((c) => c.method.startsWith('media.')),
    [
      { method: 'media.convert', params: { blob, photo: true } },
      { method: 'media.text', params: { blob } },
      { method: 'media.convert', params: { blob } },
    ],
  );
  assert.deepEqual(leftOver(d), []);
});
