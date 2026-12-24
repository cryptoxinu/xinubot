import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateRawSync } from 'node:zlib';
import { isPage, officeLoads, withoutOutward } from '../../src/tools/files/outward.ts';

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
    assert.ok(performance.now() - began < 1500, `${piece}: ${performance.now() - began} ms`);
  }
});

test('file.no_outward_refs.office', () => {
  const rel = (kind: string, more = ' TargetMode="External"'): string =>
    `<Relationships><Relationship Id="1" Type="http://x.example/${kind}" Target="https://${OUT}/a"${more}/></Relationships>`;
  assert.ok(officeLoads(zip({ 'word/_rels/settings.xml.rels': rel('attachedTemplate') })));
  assert.ok(officeLoads(zip({ 'a.xml': 'x', 'word/_rels/document.xml.rels': rel('image') })));
  assert.ok(!officeLoads(zip({ 'word/_rels/document.xml.rels': rel('hyperlink') })));
  assert.ok(!officeLoads(zip({ 'word/_rels/document.xml.rels': rel('styles', '') })));
  assert.ok(officeLoads(Buffer.from('no zip file at all')));
  assert.ok(officeLoads(zip({ 'content.xml': `<draw:image xlink:href="https://${OUT}/a"/>` })));
  assert.ok(isPage('a.HTML') && isPage('a.txt', '  <!DOCTYPE html>') && !isPage('a.md', 'about <svg>'));
});

function zip(files: Record<string, string>): Buffer {
  const [bodies, list]: [Buffer[], Buffer[]] = [[], []];
  let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = deflateRawSync(Buffer.from(text));
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(at, 42);
    bodies.push(head, Buffer.from(name), data);
    list.push(entry, Buffer.from(name));
    at += 30 + name.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...bodies, ...list, end]);
}
