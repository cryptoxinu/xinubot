import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Browser } from '../../src/browser/service.ts';
import { noChrome } from '../support/chrome-lab.ts';
import { ANSWERS, type Bot, type ErrandDay, errandDay, says } from './support/day.ts';
import { HOST, SITE } from './support/forms.ts';

const skip = { skip: noChrome };
const posts = (d: ErrandDay): string[] => d.web.asked.filter((a) => a.method === 'POST').map((a) => a.path);
const ONE = [says('That is how it stands.'), says('That is how it stands.')];
const isErrand = (o: { pin?: { why: string } | null }): boolean => o.pin?.why === 'errand';

/** The owner signs the first sheet, with the tick for sending. */
async function signed(
  t: TestContext,
  path: string,
  turns: (bot: Bot) => ReturnType<typeof says>[],
  values: Parameters<ErrandDay['fills']>[0] = ANSWERS,
  before: (d: ErrandDay) => void = () => undefined,
): Promise<{ d: ErrandDay; run: string }> {
  const d = await errandDay(t, (bot) => [bot.open(`${SITE}${path}`), bot.ask(), ...turns(bot), ...ONE]);
  before(d);
  assert.equal(await d.ask(await d.thread(), `Apply at ${SITE}${path} for me`), 'needs_owner', d.story());
  await d.fills(values, true);
  const run = d.run();
  await d.signs();
  return { d, run };
}
const send = (bot: Bot) => [bot.fill(), bot.press('submit', 'Submit application')];

test(
  'fill.quiet: a page that sends itself while it is filled in is not let, and is the owner’s',
  skip,
  async (t) => {
    const { d, run } = await signed(t, '/eager', (bot) => [bot.fill()]);
    assert.equal(await d.ends(run), 'succeeded', d.story());
    assert.deepEqual([posts(d), d.errand()['state']], [[], 'handed_over'], d.story());
    assert.match(String(d.errand()['outcome']), /sends its form when this field is filled in/);
  },
);

test(
  'sheet.recipients: whoever a page names only at the press gets nothing before the owner has signed for them',
  skip,
  async (t) => {
    const { d } = await signed(t, '/away', (bot) => [...send(bot), bot.ask(), ...send(bot)]);
    const first = d.run();
    await d.comes('the sheet that names them', () => d.card().step === 'more');
    assert.equal(d.web.hits('/take'), 0, d.story());
    assert.deepEqual(d.releases(), ['fill done'], d.story());
    assert.ok(d.card().record?.receives.includes('https://shop.example.net'), d.story());
    await d.signs();
    assert.equal(await d.ends(first), 'succeeded', d.story());
    assert.deepEqual([d.web.hits('/take'), d.errand()['state']], [1, 'accepted'], d.story());
  },
);

test('press.covered: nothing is pressed through what lies over the button', skip, async (t) => {
  const { d, run } = await signed(t, '/covered', send);
  await d.ends(run);
  assert.deepEqual([posts(d), d.errand()['press_id']], [[], null], d.story());
  assert.deepEqual(d.releases(), ['fill done'], d.story());
});

test(
  'walk.held: a form is not sent when somebody takes its page over during the last look',
  skip,
  async (t) => {
    const { d, run } = await signed(t, '/taken', send, ANSWERS, (day) => {
      day.web.set(`${HOST}/taken/now`, () => {
        const browser = day.host.port('browser') as Browser;
        const tab = browser.tabs.all.find(isErrand) ?? assert.fail('no page of a form');
        if (tab.hold === null) void browser.hold(tab.id, 'owner_sign_in').catch(() => undefined);
        return { body: 'ok' };
      });
    });
    await d.ends(run);
    assert.ok(d.web.hits('/taken/now') > 0, d.story());
    assert.deepEqual([posts(d), d.errand()['press_id']], [[], null], d.story());
  },
);

test('release.step: a page that is answered without a word is not sent a second time', skip, async (t) => {
  const { d, run } = await signed(
    t,
    '/mute',
    (bot) => [bot.fill(), bot.press('step', 'Next'), bot.press('step', 'Next')],
    { 'Full name': { text: 'Robin Lark' } },
  );
  await d.ends(run);
  assert.deepEqual([posts(d), d.errand()['state']], [['/mute/sent'], 'unconfirmed'], d.story());
  assert.deepEqual(d.releases(), ['fill done', 'step unknown'], d.story());
});

test(
  'sheet.along: a copy of a line and a sign for this visit go along, and stand on the sheet',
  skip,
  async (t) => {
    const { d, run } = await signed(t, '/copies', send);
    assert.deepEqual(d.card().record?.carries?.names, ['copy', 'csrf_token'], d.story());
    assert.equal(await d.ends(run), 'succeeded', d.story());
    assert.deepEqual([posts(d), d.errand()['state']], [['/copies/sent'], 'accepted'], d.story());
  },
);

test('sheet.editors: a line is changed as the page wants it, by one of its choices', skip, async (t) => {
  const d = await errandDay(t, (bot) => [bot.open(`${SITE}/apply`), bot.ask()]);
  await d.ask(await d.thread(), `Apply at ${SITE}/apply for me`);
  await d.fills({ ...ANSWERS, 'I accept': { on: true } }, true);
  const terms = d.card().editors?.find((x) => x.label.includes('I accept'));
  assert.equal(terms?.kind, 'check', d.story());
  const open = new Set(d.card().gaps.map((g) => g.field));
  assert.deepEqual(
    d.card().editors?.map((x) => x.field),
    d
      .card()
      .record?.lines.map((l) => l.field)
      .filter((f) => !open.has(f)),
  );
});

test('release.file: a file that went at once is not sent again for the next sheet', skip, async (t) => {
  const words = '%PDF-1.4 an invented deck';
  const d = await errandDay(t, (bot) => [
    ...[bot.open(`${SITE}/drop`), bot.ask(), bot.fill(), bot.ask(), ...send(bot), ...ONE],
  ]);
  const thread = await d.thread();
  const { body } = await d.phone.raw('POST', '/blobs', new TextEncoder().encode(words), {
    headers: { 'content-type': 'application/pdf' },
  });
  const { sha256: blob } = body as { sha256: string };
  const file = { type: 'attachment', blob, name: 'deck.pdf', mediaType: 'application/pdf' };
  const { runId } = (await d.phone.change('POST', `/threads/${thread}/messages`, {
    blocks: [
      { type: 'text', text: `Apply at ${SITE}/drop for me`, inputKind: 'typed' },
      { ...file, size: words.length, inputKind: 'attached' },
    ],
  })) as { runId: string };
  assert.equal(await d.settled(runId), 'needs_owner', d.story());
  const deck = async (more: object = {}): Promise<void> => {
    const field = d.rows('SELECT plan FROM errands').flatMap((r) => {
      const { pages } = JSON.parse(String(r['plan'])) as {
        pages: { fields: { id: string; label: string }[] }[];
      };
      return pages.flatMap((p) => p.fields).filter((f) => f.label.includes('Deck'));
    })[0];
    await d.answers({
      ...{ kind: 'edit', rev: d.card().record?.rev ?? 0, submit: true, ...more },
      values: [{ field: field?.id ?? assert.fail(d.story()), file: blob }],
    });
  };
  await d.fills({ 'Full name': { text: 'Robin Lark' } }, true);
  await deck();
  await d.signs();
  await d.comes('the second sheet', () => d.card().step === 'more');
  assert.deepEqual(posts(d), ['/uploads/file'], d.story());
  await d.signs();
  assert.equal(await d.ends(runId), 'succeeded', d.story());
  assert.deepEqual(posts(d), ['/uploads/file', '/drop/sent'], d.story());
  assert.equal(d.errand()['state'], 'accepted', d.story());
});
