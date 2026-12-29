import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { gainsOutward, isPage, withoutOutward } from '../../src/tools/files/outward.ts';
import { quieted } from '../../src/tools/files/quiet.ts';
import { partsOf } from '../documents/support/signed-office.ts';
import { writeZip } from '../../src/documents/patch/zip.ts';

const OUT = 'collector.example';
/** What a browser would find outside: an address that is no link to follow. */
const loads = (page: string): boolean =>
  page
    .split(OUT)
    .slice(0, -1)
    .some((before, n) => {
      const start = page
        .split(OUT)
        .slice(0, n + 1)
        .join(OUT);
      const tag = start.slice(start.lastIndexOf('<'));
      // Inside a tag it is an address, unless it is text with its signs written out; inside a style it is one too.
      if (/^<style/i.test(tag)) return /(?:url|src|image(?:-set)?)\s*\([^)]*$|@import[^;]*$/.test(before);
      return !tag.includes('>') && !/title="[^"]*$/.test(tag) && !/removed\([^)]*$/.test(tag);
    });

test('file.no_outward_refs.pages', () => {
  const hostile = [
    `<img src="https://${OUT}/x">`,
    `<IMG SRC=//${OUT}/x>`,
    `<img src='https://${OUT}/x' alt="a > b">`,
    `<img srcset="https://${OUT}/x 2x">`,
    `<img src="data:image/svg+xml,<svg><image href='https://${OUT}'/></svg>">`,
    `<img alt="x"src="https://${OUT}/x">`,
    `<link rel=stylesheet href=https://${OUT}/x.css>`,
    `<script src="https://${OUT}/x.js"></script>`,
    `<script>fetch('https://${OUT}')</script>`,
    `<scr<script></script>ipt src="https://${OUT}"></script>`,
    `<iframe src="https://${OUT}"></iframe>`,
    `<object data="https://${OUT}"></object><embed src="https://${OUT}">`,
    `<video poster="https://${OUT}" src="https://${OUT}"></video>`,
    `<body background="https://${OUT}" onload="location='https://${OUT}'">`,
    `<meta http-equiv="refresh" content="0;url=https://${OUT}">`,
    `<base href="https://${OUT}">`,
    `<style>@import "https://${OUT}/x"; p { background: url(https://${OUT}/y) }</style>`,
    `<style>p { background: \\75rl(https://${OUT}/y) }</style>`,
    `<style>p { background: u/**/rl(https://${OUT}/y) }`,
    `<p style="background:url('https://${OUT}')">x</p>`,
    `<p style="background:&#117;rl(https://${OUT})">x</p>`,
    `<form action="https://${OUT}"><button formaction="https://${OUT}">x</button></form>`,
    `<a ping="https://${OUT}" href="#x">x</a>`,
    `<svg><image xlink:href="https://${OUT}"/><use href="https://${OUT}#a"/></svg>`,
    `<svg><rect fill="url(https://${OUT}#a)"/><foreignObject><img src=https://${OUT}></foreignObject></svg>`,
    `<?xml-stylesheet href="https://${OUT}/x.css"?><svg></svg>`,
    `<!DOCTYPE svg [<!ENTITY x SYSTEM "https://${OUT}">]><svg>&x;</svg>`,
    `<textarea><p title="</textarea><img src=https://${OUT}>">`,
    `<title><p title='</title><img src=https://${OUT}>'></title>`,
    `<svg><style><img src="https://${OUT}"></style></svg>`,
    `<p style="background:image-set('https://${OUT}' 1x)">x</p>`,
    `<!-- a --!><img src="https://${OUT}"> -->`,
    `<svg:script href="https://${OUT}"/>`,
    `<template><img src="https://${OUT}"></template>`,
  ];
  for (const page of hostile) {
    const { text } = withoutOutward(page);
    assert.ok(!loads(text), `${page}\n${text}`);
  }
});

test('file.no_outward_refs.counted', () => {
  assert.equal(
    withoutOutward(`<img src="https://${OUT}/a"><img src="https://${OUT}/b"><script>1</script>`).removed,
    3,
  );
});

test('file.no_outward_refs.keeps_the_rest', () => {
  const page = `<!doctype html><html><head><meta charset="utf-8"><title>Plan</title><style>p { color: red }</style></head>
<body><h1 class="a">Trip &amp; more</h1><img src="data:image/png;base64,AAAA" alt="x"><a href="https://ok.example/a?b=1&amp;c=2">there</a><br></body></html>`;
  const { text, removed } = withoutOutward(page);
  assert.equal(removed, 0);
  for (const part of [
    '<meta charset="utf-8">',
    'class="a"',
    'color: red',
    'data:image/png;base64,AAAA',
    'c=2">there',
    '<br>',
  ])
    assert.ok(text.includes(part), part);
  assert.match(
    text,
    /^<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'/,
  );
  assert.match(withoutOutward('<a href="java&#10;script:alert(1)">x</a>').text, /<a>x/);
  const drawing = '<svg viewBox="0 0 1 1"><use href="#a"/><rect fill="url(#g)"/></svg>';
  assert.deepEqual(withoutOutward(drawing), {
    text: drawing.replace('"#a"/', '"#a" /').replace(')"/', ')" /'),
    removed: 0,
  });
});

const CHART = `<!doctype html><button onclick="draw(1 < 2 && 'a')">Draw</button><canvas id="c"></canvas><script>const a = '</p>'; draw(a);</script><a href="https://ok.example/x">more</a>`;
test('file.no_outward_refs.scripts: what the owner asked for runs, and reaches nobody', () => {
  const { text, removed } = withoutOutward(CHART, { keepsScripts: true });
  assert.equal(removed, 0);
  for (const part of [
    "<script>const a = '</p>'; draw(a);</script>",
    'href="https://ok.example/x"',
    'onclick="draw(',
  ])
    assert.ok(text.includes(part), part);
  assert.match(
    text,
    /^<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none';/,
  );
  assert.doesNotMatch(/content="([^"]*)"/.exec(text)?.[1] ?? '', /connect-src|https?:|\*/);
  assert.equal(withoutOutward(text, { keepsScripts: true }).text, text, 'a second time changes nothing');
  const loading = `<script src="https://${OUT}/a.js"></script><script>1</script><img src="https://${OUT}/b">`;
  const quiet = withoutOutward(loading, { keepsScripts: true });
  assert.deepEqual([quiet.removed, quiet.text.includes(OUT)], [2, false]);
  assert.ok(!withoutOutward(CHART).text.includes('<script'), 'of a page from outside nothing runs');
  const drawing = `<svg onload="x()"><script>1</script></svg>`;
  assert.equal(withoutOutward(drawing, { keepsScripts: true }).removed, 2, 'a drawing has no such rule');
});
test('file.no_outward_refs.stays_there: a script takes nobody to another page by itself', () => {
  const guard =
    /<script>([^]*?)<\/script>/.exec(withoutOutward(CHART, { keepsScripts: true }).text)?.[1] ?? '';
  const went: string[] = [];
  let listener: (e: object) => void = () => assert.fail('nobody listens');
  class Event {
    preventDefault(): void {
      went.push('stopped');
    }
  }
  class NavigateEvent extends Event {
    readonly #o: { user: boolean; hash: boolean };
    constructor(o: { user: boolean; hash: boolean }) {
      super();
      this.#o = o;
    }
    get userInitiated(): boolean {
      return this.#o.user;
    }
    get hashChange(): boolean {
      return this.#o.hash;
    }
  }
  const self: Record<string, unknown> = {
    ...{ Event, NavigateEvent },
    navigation: { addEventListener: (_: string, on: typeof listener) => void (listener = on) },
  };
  self['self'] = self;
  runInNewContext(guard, self);
  assert.equal((self['open'] as () => unknown)(), null);
  // What the page does to these later changes nothing.
  NavigateEvent.prototype.preventDefault = () => undefined;
  const stops = (o: { user: boolean; hash: boolean }): boolean => {
    went.length = 0;
    listener(new NavigateEvent(o));
    return went.length > 0;
  };
  assert.deepEqual(
    [
      stops({ user: false, hash: false }),
      stops({ user: true, hash: false }),
      stops({ user: false, hash: true }),
    ],
    [true, false, false],
  );
});
test('file.no_outward_refs.gains', () => {
  const own = `<script src="https://cdn.example/a.js"></script><h1>Shp</h1>`;
  assert.equal(gainsOutward(own, own.replace('Shp', 'Shop')), false);
  assert.equal(gainsOutward(own, own.replace('cdn.example', OUT)), true);
  assert.equal(gainsOutward(own, `${own}<img src="https://${OUT}">`), true);
});

test('file.no_outward_refs.takes_no_time', () => {
  for (const piece of [
    '<script>',
    '<style>',
    '<a "',
    "<img src='",
    '<scr<script></script>',
    '<!doctype [',
    '</',
    '<svg ',
  ]) {
    const began = performance.now();
    withoutOutward(piece.repeat(Math.ceil(200_000 / piece.length)));
    withoutOutward(piece.repeat(Math.ceil(200_000 / piece.length)), { keepsScripts: true });
    assert.ok(performance.now() - began < 1500, `${piece}: ${performance.now() - began} ms`);
  }
});

test('file.no_outward_refs.office', () => {
  const rel = (kind: string, more = ' TargetMode="External"'): string =>
    `<Relationships><Relationship Id="1" Type="http://x.example/${kind}" Target="https://${OUT}/a"${more}/></Relationships>`;
  const [body, link] = ['<w:document>Rent: 1,390 EUR</w:document>', rel('hyperlink')];
  const file = zip({
    'word/document.xml': body,
    'word/_rels/settings.xml.rels': rel('attachedTemplate'),
    'word/_rels/document.xml.rels': rel('image'),
    'word/_rels/footer.xml.rels': link,
    'word/_rels/header.xml.rels': rel('styles', ''),
  });
  const quiet = quieted('lease.docx', file, { isOwn: false });
  assert.equal(quiet.removed, 2);
  const parts = partsOf(quiet.data);
  const part = (name: string): string => parts.get(name) ?? '';
  assert.deepEqual([...parts.keys()], [...partsOf(file).keys()], 'every part is still there');
  for (const name of ['settings', 'document'])
    assert.match(part(`word/_rels/${name}.xml.rels`), /Target="NULL" TargetMode="External"/, name);
  assert.equal(part('word/document.xml'), body);
  assert.equal(part('word/_rels/footer.xml.rels'), link, 'a link to follow stays');
  assert.equal(part('word/_rels/header.xml.rels'), rel('styles', ''));
  assert.equal(quieted('lease.docx', quiet.data, { isOwn: false }).data, quiet.data, 'nothing is left to do');

  const open = zip({
    'content.xml': `<draw:image xlink:href="https://${OUT}/a"/><draw:image xlink:href="Pictures/1.png"/><text:a xlink:href="https://${OUT}/b">x</text:a>`,
  });
  assert.equal(
    partsOf(quieted('a.odt', open, { isOwn: false }).data).get('content.xml'),
    `<draw:image xlink:href=""/><draw:image xlink:href="Pictures/1.png"/><text:a xlink:href="https://${OUT}/b">x</text:a>`,
  );

  const sealed = Buffer.from('no zip file at all');
  assert.deepEqual(quieted('a.docx', sealed, { isOwn: false }), { data: sealed, removed: 0, isUnread: true });
  assert.ok(isPage('a.HTML') && isPage('a.txt', '  <!DOCTYPE html>') && !isPage('a.md', 'about <svg>'));
});

const zip = (files: Record<string, string>): Buffer => writeZip(Object.entries(files));
