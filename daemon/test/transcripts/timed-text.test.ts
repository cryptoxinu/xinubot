import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clockOf, paragraphs, partOf, timeIn, timedText } from '../../src/transcripts/timed-text.ts';

const HELLO = [
  { at: 1500, text: 'Good morning.' },
  { at: 3_604_000, text: 'And good night & bye.' },
];

test('timed_text.kinds: WebVTT, SubRip, two forms of players and TTML say the same', () => {
  const forms = {
    vtt: 'WEBVTT\n\nNOTE made up\n\n1\n00:01.500 --> 00:03.000 align:start\n<c.big>Good</c> morning.\n\n01:00:04.000 --> 01:00:05.000\nAnd good night\n&amp; bye.',
    srt: '1\r\n00:00:01,500 --> 00:00:03,000\r\n{\\an8}<i>Good morning.</i>\r\n\r\n2\r\n01:00:04,000 --> 01:00:05,000\r\nAnd good night & bye.\r\n',
    json: JSON.stringify({
      events: [
        { tStartMs: 0, id: 1 },
        { tStartMs: 1500, segs: [{ utf8: 'Good ' }, { utf8: 'morning.' }] },
        { tStartMs: 3_604_000, segs: [{ utf8: 'And good night\n& bye.' }] },
      ],
    }),
    player:
      '<?xml version="1.0"?><transcript><text start="1.5" dur="2">Good morning.</text><text start="3604" dur="1">And good night &amp;amp; bye.</text></transcript>',
    newer:
      '<timedtext format="3"><body><p t="1500" d="2000">Good morning.</p><p t="3604000">And good night &amp; bye.</p></body></timedtext>',
    ttml: '<tt xmlns="http://www.w3.org/ns/ttml"><body><div><p begin="00:00:01.500" end="00:00:03">Good <br/>morning.</p><p begin="3604s">And good night &amp; bye.</p></div></body></tt>',
  };
  for (const [name, text] of Object.entries(forms)) assert.deepEqual(timedText(text), HELLO, name);
});

test('timed_text.podcast: segments of one word are put together, and each speaker is named', () => {
  const one = (startTime: number, speaker: string, body: string) => ({
    startTime,
    endTime: startTime + 1,
    speaker,
    body,
  });
  const text = JSON.stringify({
    version: '1.0.0',
    segments: [
      one(0.4, 'Ada', 'Is'),
      one(1, 'Ada', 'it'),
      one(2, 'Ada', 'quiet'),
      one(2.2, 'Ada', '?'),
      one(3, 'Ben', 'Very.'),
    ],
  });
  const lines = timedText(text) ?? [];
  assert.deepEqual(lines, [
    { at: 400, text: 'Is it quiet?', who: 'Ada' },
    { at: 3000, text: 'Very.', who: 'Ben' },
  ]);
  assert.equal(partOf(paragraphs(lines), 0, 1000).text, '[0:00] Ada: Is it quiet?\n[0:03] Ben: Very.');
  assert.equal(timedText('WEBVTT\n\n00:01.000 --> 00:02.000\n<v.loud Ada>Hi there</v>')?.[0]?.who, 'Ada');
});

test('timed_text.rolling: a caption that rolls says each line once', () => {
  const vtt =
    'WEBVTT\n\n00:01.000 --> 00:02.000\nthe pump\n\n00:02.000 --> 00:03.000\nthe pump\nis quiet\n\n00:03.000 --> 00:04.000\nis quiet\nat night';
  assert.deepEqual(
    timedText(vtt)?.map((l) => l.text),
    ['the pump', 'is quiet', 'at night'],
  );
});

test('timed_text.none: what has no times is none, whatever it looks like', () => {
  for (const text of [
    '',
    'A tent keeps you dry.',
    '{"a":1}',
    '{broken',
    '<html><body><p>Hi</p></body></html>',
    '1:30 --> soon',
  ])
    assert.equal(timedText(text), null, text);
  // Work grows with the length and no faster: this one was made to hold a reader up.
  assert.equal(timedText('<p '.repeat(300_000)), null);
});

test('timed_text.parts: paragraphs of some sentences with their times, and nothing is lost between two parts', () => {
  const lines = Array.from({ length: 900 }, (_, i) => ({
    at: i * 4000,
    text: `Sentence number ${i} is said here.`,
  }));
  const all = paragraphs(lines);
  assert.ok(all.length > 60 && all.length < 200, String(all.length));
  let [from, whole, rounds] = [0, '', 0];
  for (;;) {
    const { text, next } = partOf(all, from, 5000);
    assert.ok(text.length <= 5000);
    whole += `${text}\n`;
    rounds++;
    if (next === undefined) break;
    assert.ok(next > from);
    from = next;
  }
  assert.ok(rounds > 5);
  for (const { text } of lines) assert.equal(whole.split(text).length, 2, text);
  // One paragraph that is longer than the room is cut, and the reading goes on behind it.
  const huge = [
    { at: 0, text: 'x'.repeat(9000) },
    { at: 500, text: 'end' },
  ];
  assert.deepEqual(partOf(huge, 0, 100).next, 1);
});

test('timed_text.clock: times are read and written alike', () => {
  for (const [text, ms] of [
    ['0:07', 7000],
    ['12:34', 754_000],
    ['1:02:03', 3_723_000],
  ] as const) {
    assert.equal(timeIn(text), ms);
    assert.equal(clockOf(ms), text);
  }
  assert.equal(timeIn('soon'), undefined);
});
