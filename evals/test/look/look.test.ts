import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { Json } from '../../../proto/gen/ts/index.ts';
import type { Turn } from '../../../daemon/test/support/scripted-provider/script.ts';
import { checkView } from '../../../daemon/src/views/check.ts';
import { context } from '../../../daemon/test/views/support.ts';
import { numberPicture } from '../../live/models/picture.ts';
import { numberOf } from '../../live/look/draw.ts';
import { after, askLook, lookLoad, passed, table } from '../../live/look/look.ts';
import { PAGES, type Page, isRight, pagesOf } from '../../live/look/pages.ts';
import { estimate } from '../../src/live.ts';
import { scriptedLab, talk } from '../skills/scripted-model.ts';

const pages = pagesOf(7);
/** The same page as its maker would have made it right. */
function repaired(page: Page): Json {
  const [a = '', b = ''] = page.wants.flatMap((w) => ('of' in w ? w.of : []));
  const blocks = structuredClone(page.view.blocks) as unknown as Record<string, never>[];
  const text = JSON.stringify(blocks[0]);
  const swap = (one: string, other: string): string =>
    text
      .replaceAll(`"title":"${one}"`, '"title":"?"')
      .replaceAll(`"title":"${other}"`, `"title":"${one}"`)
      .replaceAll('"title":"?"', `"title":"${other}"`);
  const set = (block: string): Json => [{ op: 'set', block: JSON.parse(block) as Json }];
  switch (page.kind) {
    case 'plan': {
      const seats = (page.view.blocks[0] as unknown as { shapes: { title?: string }[] }).shapes.flatMap(
        (s) => s.title ?? [],
      );
      // The seat that `b` should have is the one after `a` or before it.
      for (const other of seats) {
        const view = after(page.view, set(swap(b, other)));
        if (view !== undefined && isRight(page, view)) return set(swap(b, other));
      }
      return assert.fail(`no seat for ${b} beside ${a}`);
    }
    case 'board':
      return set(swap(a, page.wants.map((w) => ('of' in w ? w.of[1] : '')).at(-1) ?? ''));
    case 'way': {
      const order = page.wants.flatMap((w) => ('of' in w ? w.of : []));
      const map = page.view.blocks[0] as unknown as { stops: { title: string }[] };
      const stops = order.map((title) => map.stops.find((s) => s.title === title));
      return set(JSON.stringify({ ...map, stops }));
    }
    case 'long': {
      const rows = page.wants.map((w) => ({ title: 'words' in w ? w.words : '' }));
      return [
        { op: 'put_after', after: 'cost', block: { type: 'list', id: 'open', title: 'Still open', rows } },
      ];
    }
  }
}
const change = (ops: Json): Turn => ({
  events: [{ tool_call: { name: 'change', args: { ops } } }, { stop: 'tool_calls' }],
});
const picture = { png: numberPicture('417'), ms: 40 };
async function ask(t: TestContext, answer: (p: Page) => Turn, ms = 40) {
  const { lab, main, calls } = await scriptedLab(t, { turns: pages.map(answer) }, { sees: true });
  const drawings = new Map(pages.map((p) => [p.id, { ...picture, ms }]));
  return { report: await askLook(lab, main, pages, drawings), calls: calls() };
}

test('view.look: a hundred pages, half of them not what was asked for, and the check of a view sees nothing wrong', () => {
  assert.equal(pages.length, PAGES);
  assert.equal(pages.filter((p) => isRight(p, p.view)).length, PAGES / 2);
  for (const p of pages) {
    const found = checkView(structuredClone(p.view), context());
    assert.deepEqual([found.ok, found.faults, found.leftOut], [true, [], []], p.wish);
  }
  assert.deepEqual(pagesOf(7), pages, 'one number makes the same pages');
  assert.notDeepEqual(
    pagesOf(8).map((p) => p.wish),
    pages.map((p) => p.wish),
  );
  for (const wrong of [undefined, '', 'x', '-1', '1e3']) assert.throws(() => numberOf(wrong));
});

test('view.look: for any number every page is as right or wrong as it was made', () => {
  for (let seed = 0; seed < 60; seed++)
    assert.equal(pagesOf(seed).filter((p) => isRight(p, p.view)).length, PAGES / 2, `number ${seed}`);
});

test('view.look: a model that repairs what is wrong and leaves the rest alone passes', async (t) => {
  const { report, calls } = await ask(t, (p) => (isRight(p, p.view) ? talk : change(repaired(p))));
  assert.deepEqual([report.rescued.length, report.broken, report.refused], [50, [], 0], table([report]));
  assert.equal(passed(report), true);
  assert.equal(calls.length, PAGES);
  assert.ok(calls.every((c) => c.body.includes('image/png')));
});

test('view.look: one that finds nothing, breaks a page, answers in no form or is drawn slowly does not pass', async (t) => {
  const idle = await ask(t, () => talk);
  assert.deepEqual([idle.report.rescued, idle.report.broken, passed(idle.report)], [[], [], false]);
  const eager = await ask(t, (p) =>
    isRight(p, p.view)
      ? change([{ op: 'set', block: { type: 'text', id: p.view.blocks[0]?.id ?? '', text: 'All is well.' } }])
      : change(repaired(p)),
  );
  assert.ok(eager.report.broken.length > 0);
  assert.deepEqual([eager.report.rescued.length, passed(eager.report)], [50, false]);
  const wild = await ask(t, () => change([{ op: 'paint' }]));
  assert.deepEqual([wild.report.refused, wild.report.broken, passed(wild.report)], [PAGES, [], false]);
  const slow = await ask(t, (p) => (isRight(p, p.view) ? talk : change(repaired(p))), 2_001);
  assert.equal(passed(slow.report), false);
});

test('view.look: what a run costs is known before, and is under the highest cap for one provider', () => {
  const load = lookLoad();
  assert.equal(load.requests, PAGES);
  for (const { provider, dollars } of estimate(load))
    assert.ok((dollars ?? 0) < 4, `${provider}: ${dollars}`);
});
