import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { OwnerAsked } from '../../src/policy/owner-reader.ts';
import { LOCK } from '../../src/unlock/open.ts';
import { page } from '../support/fixture-web.ts';
import { LONG, errorOf, open } from '../support/pages.ts';
import { webLab } from '../support/web-lab.ts';

// R-708: several addresses in one call are judged one by one. What the owner has ordered is no reason to come back to them.

LOCK.open = true;

test('web.ordered: the pages that the owner ordered open together, wherever their addresses were read', async (t) => {
  const asked: OwnerAsked[] = [];
  const x = await webLab(t, {
    readOwner(q) {
      asked.push(q);
      return Promise.resolve({ message: q.said.at(-1)?.id ?? '', receivers: [], isSet: true });
    },
  });
  const links = Array.from({ length: 14 }, (_, i) => `https://example.org/${i}`);
  for (const l of links) x.web.set(l.slice('https://'.length), { body: page('Offer', LONG) });
  x.web.set('/links', { body: page('Links', LONG, ...links.map((l) => `<a href="${l}">there</a>`)) });
  const named = [1, 2, 3, 4, 5].map((i) => `https://example.com/page${i}`);
  for (const l of named) x.web.set(l.slice('https://'.length), { body: page('Page', LONG) });

  const work = async (words: string, proof?: string) => {
    const w = await x.p.atWork({ words, mode: 'ask', ...(proof === undefined ? {} : { proof }) });
    await open(x, w, 'https://example.com/links');
    // A mail was read as well.
    x.taint(w, { private: true, privateSources: ['mail:box'] });
    return {
      end: () => w.end(),
      /** Those that did not open, by their code. */
      async closed(...urls: string[]): Promise<string[]> {
        const got: string[] = [];
        for (let i = 0; i < urls.length; i += 5)
          for (const one of (await open(x, w, urls.slice(i, i + 5))).pages)
            if (one['status'] !== 'ok') got.push(errorOf(one).split(':')[0] ?? '');
        return got;
      },
    };
  };
  const at = 'https://example.com/links';
  const [six, open14] = [`Read ${named.join(' ')} and the first link in ${at}`, `Open every link in ${at}`];
  const session = 'session:ses_of_the_phone';

  // Six pages in two calls, one of them out of what was read: no page asks, and no reading is needed.
  const pages = await work(six, session);
  assert.deepEqual(await pages.closed(...named.slice(0, 4), links[0] ?? '', named[4] ?? ''), []);
  assert.equal(asked.length, 0);
  // An address that somebody could have put together does not take the others with it.
  assert.deepEqual(await pages.closed(named[0] ?? '', 'https://example.net/?q=secret', named[1] ?? ''), [
    'use_search',
  ]);
  await pages.end();

  // More of one source than open by themselves: the order for all is read once.
  const all = await work(open14, session);
  assert.deepEqual(await all.closed(...links), []);
  assert.equal(asked.length, 1);
  await all.end();

  // Without a proved order the limit stands as it did.
  const before = await work(open14);
  assert.deepEqual(
    await before.closed(...links),
    Array.from({ length: 4 }, () => 'use_search'),
  );
  assert.equal(asked.length, 1);
  await before.end();
});
