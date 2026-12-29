import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newOwnPost } from '../../src/connectors/x/own-post.ts';
import { COMPOSE, idFrom } from '../support/x-website.ts';

const AT = Date.UTC(2026, 11, 28, 12);
const TEXT = 'The garden is open "on Sunday". See https://garden.example.com/sunday';
const [NEW, OLD] = [idFrom(AT + 2000), idFrom(AT - 3 * 60_000)];
const at = (handle: string, id: string): string => `https://x.com/${handle}/status/${id}`;
const article = (link: string, text = TEXT.replace('https://', '')): string =>
  `main\n  article ${JSON.stringify(`Sam @sam 2s ${text}`)} [ref=e4]\n    link "2s" [ref=e5] <${link}>\narticle "Another one"`;
const seen = (o: Partial<Parameters<typeof newOwnPost>[0]>): string | null =>
  newOwnPost({
    ...{ url: 'https://x.com/home', was: COMPOSE, outline: '', handles: ['sam'], since: AT, text: TEXT },
    ...o,
  });

test('x.posted: only an own new post proves it, on its own page, in the list or beside the word that it was sent', () => {
  assert.equal(seen({ url: at('Sam', NEW) }), NEW);
  assert.equal(seen({ outline: article(at('sam', NEW)) }), NEW);
  const toast = `alert\n  text: Your post was sent.\n  link "View" [ref=e9] <${at('sam', NEW)}>`;
  assert.equal(seen({ outline: toast }), NEW);
  assert.equal(seen({ outline: toast, text: '' }), NEW);

  const none: [string, Parameters<typeof seen>[0]][] = [
    ['nothing is shown', {}],
    ['the page of somebody else', { url: at('alex', NEW) }],
    ['an older one of the owner', { url: at('sam', OLD) }],
    ['the page on which it was pressed', { url: at('sam', NEW), was: at('sam', NEW) }],
    ['the same words of somebody else', { outline: article(at('alex', NEW)) }],
    ['the same words of the owner, from before', { outline: article(at('sam', OLD)) }],
    ['another new one of the owner', { outline: article(at('sam', NEW), 'Something else.') }],
    ['nobody knows what was in the editor', { outline: article(at('sam', NEW)), text: '' }],
    [
      'a link beside the list',
      { outline: `${article(at('alex', OLD))}\n  text: x\nlink "2s" <${at('sam', NEW)}>` },
    ],
    ['another site', { url: `https://x.example.com/sam/status/${NEW}` }],
  ];
  for (const [what, o] of none) assert.equal(seen(o), null, what);
});

test('x.posted: without an account here, the menu of the site says whose posts are the owner’s', () => {
  const menu = 'link "Profile" [ref=e1] <https://x.com/garden_sam>\n';
  const o = { handles: [], outline: `${menu}${article(at('garden_sam', NEW))}` };
  assert.equal(seen(o), NEW);
  assert.equal(seen({ ...o, outline: article(at('garden_sam', NEW)) }), null);
});
