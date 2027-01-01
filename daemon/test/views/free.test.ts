import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FREE, GUIDE, NOT_ON, bundle, sketch } from '../../src/views/bundle.ts';
import { says, textOf } from '../support/loop-lab.ts';
import { codeIs } from '../support/temp-store.ts';
import { only, sends, viewLab } from './lab.ts';

const script = (text: string) => ({ files: [{ name: 'wheel.js', text }] });
const wheel = script(
  "page.on('start', ({canvas}) => { const c = canvas.getContext('2d'); c.arc(40,40,32,0,Math.PI*2); c.stroke() })",
);
const bad = [
  ['address', '// https://example.org'],
  ['address in literal', "const x = 'data:text/plain,abc'"],
  ['scheme', "const x = 'blob:sample'"],
  ['import', "import('part')"],
  ['scripts', 'importScripts()'],
  ['eval', 'eval()'],
  ['function', 'new Function()'],
  ['worker', 'new Worker()'],
  ['shared worker', 'new SharedWorker()'],
  ['markup', "const s='<section>'"],
  ['colour', "const ink='#5b3df5'"],
  ['numeric colour', 'const ink = 0x5b3df5'],
  ['numeric dark colour', 'const ink = 0xa99bff'],
  ['dark colour', "const ink='rgb(169 155 255)'"],
  ['parse', 'let = ;'],
  ...[
    'prefetch',
    'speculationrules',
    'icon',
    'serviceWorker',
    'href',
    'FontFace',
    'RTCPeerConnection',
    '<model',
    '<a',
    'url(',
  ].map((name) => [name, "const x = '" + name + "'"] as const),
] as const;
for (const [rule, text] of bad)
  test('free.check.' + rule, () => {
    const result = bundle(script('let ok = 1;\n' + text));
    assert.ok('says' in result, rule);
    assert.equal(result.line, 2);
    assert.ok(result.says.length > 8);
  });
test('free.check.size and declarations, the digest covers links and fields', () => {
  for (const name of ['icon', 'prefetch', 'speculationrules', 'serviceWorker', 'href', 'filter', 'model']) {
    assert.ok('digest' in bundle(script(`const ${name} = 42; page.size(${name} * 3)`)), name);
  }
  assert.ok('says' in bundle(script('const x = navigator.serviceWorker')));
  assert.ok('says' in bundle(script("const x = 'customscheme:sample'")));
  assert.ok('digest' in bundle(script("function draw(){return 3} page.on('start',draw)")));
  const comment = bundle(script('/* No calls here\nhttps://example.org\n*/'));
  assert.ok('says' in comment);
  assert.equal(comment.line, 2);
  const accepted = bundle(wheel);
  assert.ok('digest' in accepted);
  assert.ok('says' in bundle(script(' '.repeat(524289))));
  assert.ok(
    'says' in bundle({ files: Array.from({ length: 9 }, (_, i) => ({ name: i + '.js', text: '1' })) }),
  );
  assert.ok(
    'says' in bundle({ ...wheel, links: [{ name: 'one', label: 'One', url: 'http://example.org' }] }),
  );
  const linked = bundle({ ...wheel, links: [{ name: 'one', label: 'One', url: 'https://example.org' }] });
  assert.ok('digest' in linked);
  assert.notEqual(accepted.digest, linked.digest);
  const fields = bundle({ ...wheel, fields: [{ name: 'when', label: 'When', kind: 'date' }] });
  assert.ok('digest' in fields);
  assert.notEqual(accepted.digest, fields.digest);
});
const item = { id: 'one', kind: 'formula', x: 10, y: 20, label: '2 + 3' };
test('sketch: every line ends at another shape and every picture comes from this chat', () => {
  assert.ok(Array.isArray(sketch([item], new Set())));
  assert.ok(!Array.isArray(sketch([item, item], new Set())));
  assert.ok(!Array.isArray(sketch([{ ...item, to: 'absent' }], new Set())));
  const picture = 'c'.repeat(64);
  const photo = { ...item, kind: 'picture', picture };
  assert.ok(!Array.isArray(sketch([photo], new Set())));
  assert.ok(Array.isArray(sketch([photo], new Set([picture]))));
});
test('free.page: only a page holds a script and its ordinary view still renders', async (t) => {
  const view = {
    title: 'Wheel',
    blocks: [{ type: 'text', id: 'caption', text: 'A circle.' }],
    free: wheel,
    sketch: [item],
  };
  const lab = await viewLab(t, [sends('view', { view }), sends('page', { view }), says('Done.')]);
  await lab.x.ask(lab.thread, 'Draw the wheel.');
  assert.equal(lab.results[0]?.isError, true);
  assert.equal(lab.results[1]?.isError, false, JSON.stringify(lab.results[1]));
  const { id } = only(lab);
  const made = lab.views().find((v) => v.id === id);
  assert.ok(made);
  assert.equal(made.body.free?.files[0]?.text, wheel.files[0]?.text);
  assert.deepEqual(made.body.sketch, [item]);
  assert.equal(made.body.blocks[0]?.type, 'text');
  const read = await lab.get(made.id);
  assert.deepEqual(read.view.free, made.body.free);
  assert.equal(lab.rows('SELECT kept_at FROM views')[0]?.['kept_at'] !== null, true);
});

test('free.store: removing a page makes one place and restore also respects the five-page limit', async (t) => {
  const lab = await viewLab(t, []);
  async function send(n: number) {
    const view = {
      title: 'Wheel ' + n,
      blocks: [{ type: 'text', id: 'caption', text: 'A circle.' }],
      free: wheel,
    };
    lab.x.script.add(sends('page', { view }), says('Done.'));
    await lab.x.ask(lab.thread, 'Draw wheel ' + n);
  }
  for (let n = 1; n <= 5; n++) await send(n);
  assert.equal(lab.views().length, 5);
  const id = lab.views()[0]?.id ?? assert.fail('no page');
  await send(6);
  assert.equal(lab.views().length, 5);
  await lab.x.route('DELETE /views/{id}', { id }, { clientOpId: 'remove-wheel' });
  await send(7);
  assert.equal(lab.rows('SELECT id FROM views WHERE removed_at IS NULL').length, 5);
  await assert.rejects(
    lab.x.route('POST /views/{id}/restore', { id }, { clientOpId: 'restore-wheel' }),
    codeIs('conflict'),
  );
  await assert.rejects(lab.get(id), codeIs('not_found'));
});

test('free.off: while the apps draw no free page, the guide says so and names what comes nearest', async (t) => {
  assert.equal(FREE.open, false);
  t.after(() => {
    FREE.open = false;
  });
  const asks = async (words: string): Promise<string> => {
    const lab = await viewLab(t, [sends('help', { words }), says('Done.')]);
    await lab.x.ask(lab.thread, 'Make me a small game.');
    return textOf(lab.x.script.seen.at(-1));
  };
  const off = await asks('free');
  assert.ok(off.includes('Free pages are not turned on yet'), off);
  assert.ok(!off.includes('view.free'), off);
  assert.match(NOT_ON, /offer the nearest thing/);
  FREE.open = true;
  assert.ok((await asks('free')).includes(GUIDE.slice(0, 60)));
});
