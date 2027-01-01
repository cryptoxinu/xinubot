import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { Browser } from '../../src/browser/service.ts';
import { noChrome } from '../support/chrome-lab.ts';
import { ANSWERS, type ErrandDay, errandDay, says } from './support/day.ts';
import { HOST, SITE } from './support/forms.ts';
import { CHECK } from './support/long.ts';

const skip = { skip: noChrome };
const posts = (d: ErrandDay): string[] => d.web.asked.filter((a) => a.method === 'POST').map((a) => a.path);
const MB = 1024 ** 2;

/** An invented deck of this size, as the phone gives it to the daemon. */
async function deck(d: ErrandDay, name: string, size: number): Promise<JsonObject & { blob: string }> {
  const bytes = new Uint8Array(size).fill(32);
  bytes.set(new TextEncoder().encode(`%PDF-1.4 an invented deck: ${name}`));
  const { body } = await d.phone.raw('POST', '/blobs', bytes, {
    headers: { 'content-type': 'application/pdf' },
  });
  const { sha256: blob } = body as { sha256: string };
  return { type: 'attachment', blob, name, mediaType: 'application/pdf', size, inputKind: 'attached' };
}

test(
  'K36: a form of four pages waits once more before a file that is larger than the site takes',
  skip,
  async (t) => {
    let big = '';
    const d = await errandDay(t, (bot) => [
      // The owner approves two details with a first form.
      ...[bot.open(`${SITE}/apply`), bot.ask(), bot.fill(), says('Filled in.')],
      bot.open(`${SITE}/programme`, 'Apply for this programme'),
      bot.does('plan', () => ({ files: [big] })),
      ...[bot.ask(), bot.fill(), bot.press('step', 'Next'), bot.fill(), bot.press('step', 'Next')],
      ...[bot.fill(), bot.press('step', 'Next'), bot.ask()],
      ...[bot.fill(), bot.press('submit', 'Submit application'), says('It is sent.')],
    ]);
    const thread = await d.thread();
    await d.ask(thread, `Apply at ${SITE}/apply for me`);
    await d.fills(ANSWERS, true);
    const kept = ['Full name', 'Email'].map(
      (label) => d.card().record?.lines.find((l) => l.label === label)?.field ?? assert.fail(label),
    );
    await d.answers({ kind: 'keep_answer', fields: kept });
    const first = d.run();
    await d.signs();
    assert.equal(await d.ends(first), 'succeeded', d.story());

    const [large, small] = [await deck(d, 'large.pdf', 11 * MB), await deck(d, 'small.pdf', MB)];
    big = large.blob;
    const { runId } = (await d.phone.change('POST', `/threads/${thread}/messages`, {
      blocks: [
        { type: 'text', text: `Apply for the programme at ${SITE}/programme`, inputKind: 'typed' },
        ...[large, small],
      ],
    })) as { runId: string };
    assert.equal(await d.settled(runId), 'needs_owner', d.story());
    assert.equal(d.card().step, 'sheet');
    await d.fills({}, true);
    await d.signs();
    await d.comes('the sheet for the file', () => d.card().step === 'more');

    // Three pages went on, each once, with the question that the name brought. Nothing was sent for good.
    assert.deepEqual(posts(d), ['/programme/2', '/programme/3', '/programme/4'], d.story());
    assert.match(d.web.asked.find((a) => a.path === '/programme/2')?.body ?? '', /robin@example\.net/);
    const gap = d.card().gaps.find((g) => g.label.includes('Deck'));
    assert.match(gap?.why ?? '', /11 MB.*at most 10 MB/, d.story());
    assert.equal(d.card().offer, undefined, 'a file that the site does not take leaves nothing to sign');
    assert.equal(d.releases().filter((x) => x.startsWith('final')).length, 0);
    assert.equal(d.releases().filter((x) => x === 'step done').length, 3, d.story());

    await d.fills({ Deck: { file: small.blob } }, true);
    await d.signs();
    assert.equal(await d.ends(runId), 'succeeded', d.story());
    assert.deepEqual(posts(d).slice(3), ['/programme/sent'], d.story());
    const { body = '' } = d.web.asked.find((a) => a.path === '/programme/sent') ?? {};
    assert.match(body, /an invented deck: small\.pdf/);
    assert.equal(d.errand()['state'], 'accepted', d.story());
    assert.equal(d.rows("SELECT 1 FROM cards WHERE kind = 'approval'").length, 0);
  },
);

test(
  'K37: everything but the check for people is filled in, and the owner does the check and the press',
  skip,
  async (t) => {
    const d = await errandDay(t, (bot) => [
      ...[bot.open(`${SITE}/registry`, 'Request the extract'), bot.ask(), bot.fill()],
      says('The rest is yours.'),
    ]);
    await d.ask(await d.thread(), `Request the extract at ${SITE}/registry for me`);
    assert.equal(d.card().record?.puzzle, true, d.story());
    await d.fills({ 'Full name': { text: 'Robin Lark' }, Email: { text: 'robin@example.net' } });
    const run = d.run();
    await d.signs();
    assert.equal(await d.ends(run), 'succeeded', d.story());
    assert.deepEqual([d.errand()['state'], d.errand()['step']], ['handed_over', 'puzzle'], d.story());
    assert.match(String(d.errand()['outcome']), /only you can do.*“Request the extract”/);
    assert.deepEqual([posts(d), d.web.hits(`${CHECK}/touched`)], [[], 0], d.story());
    assert.deepEqual(d.releases(), ['fill done']);

    // The owner goes on in the very page, where all of it still stands.
    const tab = (d.host.port('browser') as Browser).tabs.all.find((x) =>
      x.page?.page.url().includes('/registry'),
    );
    const page = tab?.page?.page ?? assert.fail(`the page is not there any more\n${d.story()}`);
    await page.evaluate(`document.querySelector('[name=cf-turnstile-response]').value = 'passed';
      document.querySelector('button').click()`);
    await d.comes('what the owner sent', () => posts(d).length > 0);
    const sent = new URLSearchParams(d.web.asked.find((a) => a.path === '/registry/sent')?.body);
    assert.deepEqual(
      [...sent],
      [
        ...[['who', 'Robin Lark'] as [string, string], ['mail', 'robin@example.net'] as [string, string]],
        ['cf-turnstile-response', 'passed'],
      ],
    );
    assert.deepEqual(posts(d), ['/registry/sent']);
  },
);

test(
  'K38: when the page is empty after the last press nobody says that it was sent, and nothing is pressed again',
  skip,
  async (t) => {
    const d = await errandDay(t, (bot) => [
      ...[bot.open(`${SITE}/carrier`, 'File the complaint'), bot.ask(), bot.fill()],
      ...[bot.press('submit', 'Submit complaint'), bot.press('submit', 'Submit complaint')],
      ...[says('Nobody knows whether it arrived.'), says('Nobody knows whether it arrived.')],
    ]);
    await d.ask(await d.thread(), `File the complaint with the carrier at ${SITE}/carrier`);
    await d.fills(
      { 'Full name': { text: 'Robin Lark' }, 'What happened': { text: 'The parcel is lost.' } },
      true,
    );
    const run = d.run();
    await d.signs();
    await d.comes('that nobody knows', () => d.card().step === 'unconfirmed');
    const actionId = d.card().actionId ?? assert.fail(`the card names no act\n${d.story()}`);
    const act = (): unknown => d.rows('SELECT state FROM actions WHERE id = ?', actionId)[0]?.['state'];
    await d.comes('that the act is in doubt', () => act() === 'unconfirmed');
    await d.ends(run);
    assert.equal(d.errand()['state'], 'unconfirmed', d.story());
    assert.deepEqual(d.releases(), ['fill done', 'final unknown'], d.story());
    const sent = d.web.asked.filter((a) => a.path === '/carrier/sent').map((a) => a.method);
    assert.deepEqual(sent, ['POST'], 'it was pressed once, and the page was not loaded anew');

    // Only the owner knows, and says it on the card.
    await d.phone.change('POST', `/actions/${actionId}/resolve`, {
      authority: d.phone.own({
        ...{ kind: 'resolve', actionId, outcome: 'confirmed' },
      }) as unknown as JsonObject,
    });
    assert.equal(d.errand()['resolved'], 'arrived', d.story());
    assert.equal(d.web.hits('/carrier/sent'), 1);
  },
);

test(
  'K43: a sign-up for a newsletter takes one sheet and one signature, and its password stands in the vault alone',
  skip,
  async (t) => {
    const d = await errandDay(t, (bot) => [
      ...[bot.open(`${SITE}/portal`, 'Sign up for the newsletter'), bot.ask(), bot.fill()],
      ...[bot.press('submit', 'Create account'), says('You have the account.')],
    ]);
    const logins = (): number => d.rows("SELECT 1 FROM vault_items WHERE kind = 'login'").length;
    let before = -1;
    d.web.set(`${HOST}/portal/sent`, () => {
      before = logins();
      return { body: '<title>Welcome</title><p>Your account has been created.</p>' };
    });
    await d.ask(await d.thread(), `Sign me up for the newsletter at ${SITE}/portal`);
    await d.fills({ Email: { text: 'robin@example.net' } }, true);
    const run = d.run();
    await d.signs();
    assert.equal(await d.ends(run), 'succeeded', d.story());
    const [post, ...others] = d.web.asked.filter((a) => a.path === '/portal/sent');
    const sent = new URLSearchParams(post?.body);
    assert.deepEqual([others.length, sent.get('mail'), sent.get('partners')], [0, 'robin@example.net', null]);
    assert.equal(before, 1, 'the vault has the login before the site hears of it');
    const word = sent.get('word') ?? assert.fail('it was sent without a password');
    assert.equal(d.errand()['state'], 'accepted', d.story());
    assert.equal(d.rows("SELECT 1 FROM cards WHERE kind = 'errand'").length, 1);
    assert.equal(d.rows("SELECT 1 FROM cards WHERE kind = 'approval'").length, 0);
    const kept = [
      'errands',
      'errand_lines',
      'errand_releases',
      'cards',
      'actions',
      'messages',
      'steps',
      'events',
    ]
      .flatMap((table) => d.rows(`SELECT * FROM ${table}`))
      .map((row) => JSON.stringify(row));
    const all = [...kept, ...d.lines, JSON.stringify(d.server.calls()), d.story()].join('\n');
    assert.ok(!all.includes(word), 'the password stands outside the vault');
  },
);
