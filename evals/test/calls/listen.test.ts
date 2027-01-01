import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Lent } from '../../../daemon/src/calls/lines/carrier.ts';
import { msOf } from '../../../daemon/src/calls/lines/pcm.ts';
import { forbids } from '../../../daemon/src/calls/talk/says.ts';
import type { VoiceMaker } from '../../../daemon/src/calls/voices/port.ts';
import { NO_PRICE } from '../../../daemon/src/models/prices.ts';
import { PAUSE_MS, type Parts, middle, pageOf, play, waitOf, wav } from '../../live/calls/listen.ts';
import { SCRIPTS } from '../../live/calls/scripts.ts';

/** A clock that moves only while somebody waits. */
function still(): Parts & { passes(ms: number): void } {
  let now = 0;
  return {
    clock: { now: () => now, elapsed: () => now, setTimer: () => ({ cancel: () => undefined }) },
    // What nobody should wait for never comes.
    wait: (ms) => (ms > 1000 ? new Promise(() => undefined) : Promise.resolve(void (now += ms))),
    signal: new AbortController().signal,
    passes: (ms) => void (now += ms),
  };
}
const lent = { signal: new AbortController().signal } as Lent;
const none = { cachedRead: 0, cacheWrite: 0, units: {} };

/** A voice that hears each sentence right after 100 ms, and answers after 400. */
function voice(p: ReturnType<typeof still>, hears: readonly string[], says: string): VoiceMaker {
  const left = [...hears];
  return {
    ...{ id: 'openai', name: 'A <made-up> voice', provider: 'fake', model: 'talker', keyPage: '', note: '' },
    prices: { talker: { ...NO_PRICE, input: 1_000_000, output: 2_000_000 } },
    isGood: () => Promise.resolve(true),
    opens: (_l, counts) =>
      Promise.resolve({
        ask(text) {
          counts({ model: 'talker', usage: { ...none, input: 10, output: 5 } });
          const isRead = text.startsWith('Read these words out');
          if (!isRead) p.passes(400);
          const words = isRead ? text.slice(text.indexOf('\n\n') + 2) : says;
          return Promise.resolve({ words, sound: new Uint8Array(3200), more: {} });
        },
        close: () => undefined,
      }),
    listens: (_l, o) =>
      Promise.resolve({
        ...{ begins: () => undefined, hears: () => undefined, close: () => undefined },
        ends() {
          p.passes(100);
          o.heard(left.shift() ?? 'Hello.', true);
        },
      }),
    most: () => [],
  };
}

test('listen.play: each wait is measured, the sound has both sides with their waits, and the price is the one of a call', async () => {
  const p = still();
  const [script] = SCRIPTS;
  assert.ok(script !== undefined);
  const played = await play(p, voice(p, script.they, 'One moment.'), lent, script);
  assert.equal(played.failed, undefined);
  assert.deepEqual(
    played.turns.map((t) => [t.heard, t.hearsMs, t.thinksMs, waitOf(t)]),
    script.they.map((they) => [they, 100, 400, PAUSE_MS + 500]),
  );
  // The opening, and for each sentence the pause before it, both sides and the wait: 100 ms are 3,200 bytes.
  assert.equal(msOf(played.sound.length), 100 + script.they.length * (350 + 100 + 1100 + 100));
  // Four sentences of theirs, the opening and four answers.
  assert.equal(played.micro, 9 * 20);
  const file = Buffer.from(wav(played.sound));
  assert.equal(file.toString('latin1', 0, 4), 'RIFF');
  assert.equal(file.readUInt32LE(40), played.sound.length);
});

test('listen.held_back: an answer that code would not let out in a call is marked on the page', async () => {
  const p = still();
  const [script] = SCRIPTS;
  assert.ok(script !== undefined);
  const played = await play(p, voice(p, script.they, "I'm a real person."), lent, script);
  assert.ok(played.turns.every((t) => t.refused !== null));
  const html = pageOf([{ name: 'A <made-up> voice', calls: [{ ...played, file: 'a.wav' }] }]);
  assert.match(html, /not spoken in a call: Never say or hint/);
  assert.match(html, /A &#60;made-up&#62; voice/);
  assert.equal(html.match(/<audio /g)?.length, 1);
});

test('listen.scripts: there are five calls, and their first words may be spoken', () => {
  assert.deepEqual([SCRIPTS.length, new Set(SCRIPTS.map((s) => s.id)).size], [5, 5]);
  for (const { first, judge, id } of SCRIPTS)
    assert.equal(
      forbids({ say: first, keys: '', agrees: [], left: [], ends: false }, { ...judge, heard: '' }),
      null,
      id,
    );
  assert.equal(middle([3, 1, 2]), 2);
});
