import assert from 'node:assert/strict';
import type { WikiPageAnswer, WikiPageView, WikiSourceAnswer, WikiSourceView } from '@xinu/proto';
import { idMaker } from '../../../src/ids.ts';
import { publish } from '../../../src/wiki/publish.ts';
import { readPage } from '../../../src/wiki/rows.ts';
import type { Part, World } from '../part.ts';

const SPACE = 'work';
const PLAN = 'The old mill is mended first. The wheel comes last.';
const [WRITTEN, CORRECTED] = ['The wheel comes last.', 'The wheel comes in May.'];

const pageOf = async ({ d }: World, id: string): Promise<WikiPageView> =>
  (await d.phone.call('GET', `/wiki/${SPACE}/pages/${id}`)) as unknown as WikiPageView;

/** A page of the wiki with a file of the owner as its source, and a line that they have corrected. */
export const wiki: Part = {
  ...{ name: 'wiki', letter: 'd' },
  async put(w) {
    const { d } = w;
    await w.sign({ kind: 'thing_setting', key: `wiki.${SPACE}`, value: { v: 1, kinds: ['added', 'said'] } });
    await d.phone.change('POST', `/wiki/${SPACE}/offer`, { kinds: ['telegram'] });
    const { pageId } = (await d.phone.change('POST', `/wiki/${SPACE}/pages`, {
      name: 'Old Mill',
    })) as unknown as WikiPageAnswer;
    const kept = await d.phone.raw('POST', '/blobs', new TextEncoder().encode(PLAN), {
      headers: { 'content-type': 'application/octet-stream' },
    });
    const { sha256: blob } = kept.body as { sha256: string };
    const { sourceId: source } = (await d.phone.change('POST', `/wiki/${SPACE}/sources`, {
      ...{ blob, name: 'mill.txt', pages: [pageId] },
    })) as unknown as WikiSourceAnswer;
    // What a night leaves. That it does so by itself is for the tests of the wiki.
    const now = d.host.clock.now();
    d.store.tx((t) => {
      const line = { section: 'history', text: WRITTEN, sources: [source], drops: [] };
      const baseRev = readPage(t, SPACE, pageId)?.rev ?? 0;
      const change = { space: SPACE, pageId, baseRev, add: [line], read: [{ source }] };
      assert.equal(publish(t, change, { newId: idMaker(d.host.clock), now }), 'published');
      t.prepare(
        "INSERT INTO wiki_nights (day, calls, micro, created_at) VALUES ('2026-01-05', 1, 400, ?)",
      ).run([now]);
    });
    const { rev, lines } = await pageOf(w, pageId);
    await d.phone.change('PUT', `/wiki/${SPACE}/pages/${pageId}/lines/${lines[0]?.id ?? ''}`, {
      ...{ rev, text: CORRECTED },
    });
    return { pageId, source };
  },
  async tries(w, found) {
    const { pageId, source } = found as { pageId: string; source: string };
    const { title, lines } = await pageOf(w, pageId);
    assert.deepEqual(
      [title, lines.map((l) => [l.text, l.byOwner, l.sources])],
      ['Old Mill', [[CORRECTED, true, [source]]]],
    );
    const view = (await w.d.phone.call(
      'GET',
      `/wiki/${SPACE}/sources/${source}`,
    )) as unknown as WikiSourceView;
    assert.deepEqual([view.title, view.text], ['mill.txt', PLAN]);
  },
};
