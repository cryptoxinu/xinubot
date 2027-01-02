import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { readBlob } from '../../src/tools/stored.ts';
import type { PageCards } from '../../src/web/link-cards.ts';
import { FROM_WEB } from '../../src/web/results.ts';
import type { AtWork } from '../support/engine-start.ts';
import { redirect } from '../support/fixture-web.ts';
import { LONG, open, task } from '../support/pages.ts';
import { pngOf, widthOf } from '../support/picture.ts';
import { ON_MAC } from '../support/sandbox-lab.ts';
import { DEVICE } from '../support/temp-store.ts';
import { SPACE, type WebLab, webLab } from '../support/web-lab.ts';

/** The sandbox is tried when a command needs it, and until then no picture is made small. */
const holds = async (x: WebLab, w: AtWork): Promise<void> => {
  await x.call(w, 'shell', { op: 'run', command: 'true' });
  assert.equal(await x.p.port('sandbox').available(), true);
};
const pageWith = (picture: string, icon = '/icon.png'): string =>
  `<!doctype html><title>Tents</title><meta property="og:site_name" content="The tent shop">
   <meta property="og:image" content="${picture}"><link rel="icon" href="${icon}"><p>${LONG}</p>`;

test(
  'link.card: title, site, icon and one small picture, of a page that was read and of no other',
  ON_MAC,
  async (t) => {
    const x = await webLab(t);
    const w = await task(x);
    await holds(x, w);
    const cards = x.p.port('linkCards') as PageCards;
    const png = (b: Buffer) => ({ type: 'image/png', body: b });
    x.web.set('/icon.png', png(pngOf(128, 128)));
    x.web.set('/big.png', png(pngOf(1600, 800)));
    x.web.set('/start', redirect('https://example.com/tents'));
    x.web.set('/tents', { body: pageWith('/big.png') });
    await open(x, w, 'https://example.com/start#top');
    await cards.done();
    const card = await cards.of(SPACE, 'https://example.com/tents', DEVICE);
    assert.deepEqual(
      [card?.title, card?.site, card?.url],
      ['Tents', 'The tent shop', 'https://example.com/tents'],
    );
    assert.deepEqual(await cards.of(SPACE, 'https://example.com/start', DEVICE), card);
    const blobs = x.p.port('blobs');
    const picture = await readBlob(blobs, card?.picture?.sha256 ?? '');
    const icon = await readBlob(blobs, card?.icon?.sha256 ?? '');
    assert.deepEqual([widthOf(picture), widthOf(icon)], [640, 64]);
    const labels = x.p.read((r) =>
      r.prepare('SELECT labels, origin FROM blobs WHERE sha256 = ?').get([card?.picture?.sha256 ?? '']),
    );
    assert.deepEqual([JSON.parse(String(labels?.['labels'])), labels?.['origin']], [FROM_WEB, 'untrusted']);
    assert.deepEqual(readdirSync(join(x.p.f.dir.root, 'workspaces', '.pictures')), []);

    // Another space has not read it, and asking for the card of a link opens nothing.
    const before = x.web.asked.length;
    assert.equal(await cards.of('home', 'https://example.com/tents', DEVICE), null);
    assert.equal(await cards.of(SPACE, 'https://example.com/never', DEVICE), null);
    assert.equal(x.web.asked.length, before);
    // Its life is a day.
    await x.p.clock.advance(24 * 60 * 60_000 + 1);
    assert.equal(await cards.of(SPACE, 'https://example.com/tents', DEVICE), null);
  },
);

test(
  'link.card: a picture that is private, false, huge or a program is left out, and the card stays',
  ON_MAC,
  async (t) => {
    const x = await webLab(t);
    const w = await task(x);
    await holds(x, w);
    const cards = x.p.port('linkCards') as PageCards;
    x.web.net.names.set('inside.example.com', ['192.168.1.7']);
    x.web.set('/to-private.png', redirect('https://10.0.0.1/x.png'));
    x.web.set('/drawing.svg', { type: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg"/>' });
    x.web.set('/false.png', { type: 'image/png', body: '<script>1</script>' });
    x.web.set('/broken.png', { type: 'image/png', body: pngOf(40, 40).subarray(0, 20) });
    x.web.set('/bomb.png', { type: 'image/png', body: pngOf(8, 8, { width: 60_000, height: 60_000 }) });
    x.web.set('/large.png', { type: 'image/png', body: Buffer.alloc(5_000_001) });
    const pictures = [
      ...['https://127.0.0.1/x.png', 'https://inside.example.com/x.png', '/to-private.png', '/drawing.svg'],
      ...['/false.png', '/broken.png', '/bomb.png', '/large.png', 'file:///etc/hosts', '/not-there.png'],
    ];
    for (const [i, picture] of pictures.entries()) {
      x.web.set(`/page-${i}`, { body: pageWith(picture, 'data:image/png;base64,AAAA') });
      await open(x, w, `https://example.com/page-${i}`);
    }
    await cards.done();
    for (const [i, picture] of pictures.entries()) {
      const card = await cards.of(SPACE, `https://example.com/page-${i}`, DEVICE);
      assert.deepEqual([card?.title, card?.icon, card?.picture], ['Tents', undefined, undefined], picture);
    }
    assert.ok(x.web.net.opened.every((a) => a.startsWith('45.20.0.')));
  },
);
