import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LineNews } from '../../../src/calls/line.ts';
import type { Media } from '../../../src/calls/lines/carrier.ts';
import { RATE } from '../../../src/calls/lines/pcm.ts';
import { Room } from '../../../src/calls/lines/room.ts';
import { Mouth, Used } from '../../../src/calls/voices/mouth.ts';
import type { EarOrder, OneTurn } from '../../../src/calls/voices/port.ts';
import { FakeClock } from '../../support/fake-clock.ts';

// What is said in a call is written down whole, or says that something is missing.

/** So many milliseconds of a voice, or of nothing. */
const sound = (ms: number, high: number): Uint8Array => {
  const made = Buffer.alloc((ms * RATE) / 500);
  for (let i = 0; i < made.length / 2; i += 1)
    made.writeInt16LE(Math.round(high * Math.sin((2 * Math.PI * 440 * i) / RATE)), i * 2);
  return made;
};
const [VOICE, NOTHING] = [sound(500, 8000), sound(700, 0)];

class Leg implements Media {
  #sound: (pcm: Uint8Array) => void = () => undefined;
  #mark: (name: string) => void = () => undefined;
  #key: () => void = () => undefined;
  #end: () => void = () => undefined;
  onSound(fn: (pcm: Uint8Array) => void): void {
    this.#sound = fn;
  }
  onMark(fn: (name: string) => void): void {
    this.#mark = fn;
  }
  onKey(fn: () => void): void {
    this.#key = fn;
  }
  onEnd(fn: () => void): void {
    this.#end = fn;
  }
  /** So many pieces of sound went out to them. */
  played = 0;
  play(): void {
    this.played += 1;
  }
  mark(name: string): void {
    queueMicrotask(() => this.#mark(name));
  }
  clear(): void {
    // There is nothing that waits.
  }
  speaks(...all: Uint8Array[]): void {
    for (const pcm of all) this.#sound(pcm);
  }
  presses(): void {
    this.#key();
  }
  leaves(): void {
    this.#end();
  }
}

type Heard = Extract<LineNews, { is: 'heard' }>;
interface Lab {
  clock: FakeClock;
  room: Room;
  /** Each connection to somebody who writes down, in its order. */
  ears: EarOrder[];
  /** So many tries to reach one fail. */
  fails: number;
  /** The voice has read nothing out before this. */
  reading: Promise<void>;
  heard(): Promise<Heard[]>;
  /** The lines as they are now: who, how, and what. */
  lines(): Promise<string[]>;
}
function lab(greets = false): Lab {
  const clock = new FakeClock();
  const turn: OneTurn = {
    async ask(text) {
      await x.reading;
      return { words: text.split('\n\n').at(-1) ?? '', sound: sound(100, 8000), more: {} };
    },
    close: () => undefined,
  };
  const x: Lab = {
    ...{ clock, ears: [], fails: 0, reading: Promise.resolve() },
    room: new Room(
      {
        ...{ clock, used: new Used(), log: () => undefined, ends: () => undefined },
        mouth: new Mouth({ clock, opens: () => Promise.resolve(turn) }),
        ear: (order) => {
          if (x.fails > 0) {
            x.fails -= 1;
            return Promise.reject(new Error('nobody is there'));
          }
          x.ears.push(order);
          const nothing = (): void => undefined;
          return Promise.resolve({ begins: nothing, hears: nothing, ends: nothing, close: nothing });
        },
      },
      { callId: 'act_1', first: 'Hi there.', greets, names: [] },
    ),
    async heard() {
      await clock.advance(0);
      const all = await x.room.news(0, AbortSignal.abort());
      return all.filter((n) => n.is === 'heard');
    },
    async lines() {
      const now = new Map((await x.heard()).map((n) => [n.key, n]));
      return [...now.values()].map(
        (n) => `${n.who} ${n.broken === true ? 'cut' : n.whole ? 'said' : 'hearing'}: ${n.text}`,
      );
    },
  };
  return x;
}
/** Somebody is there, and the bot has said its first words. */
async function talks(x: Lab): Promise<Leg> {
  const them = new Leg();
  x.room.joins(them);
  await x.clock.advance(100);
  return them;
}

test('room.owner_twice: what the owner says by telephone and then in an app stands there as two sentences', async () => {
  const x = lab();
  await talks(x);
  const phone = new Leg();
  x.room.ownerJoins(phone, 'Press a key.');
  phone.presses();
  await x.clock.advance(0);
  phone.speaks(VOICE, NOTHING);
  await x.clock.advance(0);
  x.ears.at(-1)?.heard('Half past is fine.', true);
  x.room.ownerLeaves(phone);
  await x.clock.advance(0);

  const app = x.room.sound();
  await app.speaks(true);
  for (const pcm of [VOICE, NOTHING]) app.said(pcm);
  await x.clock.advance(0);
  x.ears.at(-1)?.heard('And outside.', true);
  assert.deepEqual(await x.lines(), ['owner said: Half past is fine.', 'owner said: And outside.']);
});

test('room.ear_lost: a sentence whose words are lost on the way says so, and the next one is written', async () => {
  const x = lab();
  const them = await talks(x);
  them.speaks(VOICE);
  await x.clock.advance(0);
  x.ears[0]?.heard('Seven is', false);
  x.ears[0]?.lost();
  await x.clock.advance(1000);
  assert.deepEqual(await x.lines(), ['them cut: Seven is']);
  assert.equal(x.ears.length, 2, 'somebody else writes from here on');
  them.speaks(NOTHING);
  await x.clock.advance(0);
  // What the first one still sends counts no more.
  x.ears[0]?.heard('Seven is free.', true);
  x.ears[1]?.heard('full tonight.', true);
  them.speaks(VOICE, NOTHING);
  await x.clock.advance(0);
  x.ears[1]?.heard('Is eight fine?', true);
  assert.deepEqual(await x.lines(), [
    ...['them cut: Seven is', 'them said: full tonight.', 'them said: Is eight fine?'],
  ]);
});

test('room.no_ear: where nobody can write it down there is a line all the same', async () => {
  const x = lab();
  x.fails = 100;
  const them = await talks(x);
  them.speaks(VOICE, NOTHING);
  await x.clock.advance(5000);
  assert.deepEqual(await x.lines(), ['them cut: …']);
  x.fails = 0;
  await x.clock.advance(10_000);
  them.speaks(VOICE, NOTHING);
  await x.clock.advance(0);
  x.ears.at(-1)?.heard('Hello?', true);
  assert.deepEqual(await x.lines(), ['them cut: …', 'them said: Hello?']);
});

test('room.unfinished: a sentence whose end never comes does not stay open for ever', async () => {
  const x = lab();
  const them = await talks(x);
  them.speaks(VOICE, NOTHING);
  await x.clock.advance(0);
  x.ears[0]?.heard('We could', false);
  assert.deepEqual(await x.lines(), ['them hearing: We could']);
  await x.clock.advance(9000);
  assert.deepEqual(await x.lines(), ['them cut: We could']);
});

test('room.noise: a noise is no sentence, and takes no words from the next one', async () => {
  const x = lab();
  const them = await talks(x);
  them.speaks(VOICE, NOTHING);
  await x.clock.advance(4000);
  them.speaks(VOICE, NOTHING);
  await x.clock.advance(0);
  x.ears[0]?.heard('Hello?', true);
  await x.clock.advance(10_000);
  const heard = await x.heard();
  assert.deepEqual(
    heard.map((n) => n.text),
    ['Hello?'],
  );
});

test('room.forget: of a call that is forgotten no word stays, none comes after it, and none is sent for a note', async () => {
  const x = lab();
  const them = await talks(x);
  them.speaks(VOICE);
  await x.clock.advance(0);
  x.ears[0]?.heard('We have seven.', true);
  assert.deepEqual(await x.lines(), ['them said: We have seven.']);
  x.room.forget();
  them.speaks(VOICE);
  await x.clock.advance(0);
  x.ears[0]?.heard('And eight.', true);
  x.room.end('done', (lines) => `\n\n${lines}`);
  await x.clock.advance(5000);
  assert.deepEqual([await x.lines(), await x.room.note()], [[], null]);
});

test('room.last_words: what was said right before the end is still written down', async () => {
  const x = lab();
  const them = await talks(x);
  them.speaks(VOICE);
  await x.clock.advance(0);
  x.room.end('done', (lines) => `\n\n${lines}`);
  await x.clock.advance(500);
  x.ears[0]?.heard('Done, see you at seven.', true);
  assert.deepEqual(await x.lines(), ['them said: Done, see you at seven.']);
  assert.match((await x.room.note()) ?? '', /They: Done, see you at seven\./);

  // Nobody waits longer than a moment for words that do not come.
  const y = lab();
  const other = await talks(y);
  other.speaks(VOICE);
  await y.clock.advance(0);
  y.ears[0]?.heard('Done, see', false);
  y.room.end('done', (lines) => `\n\n${lines}`);
  await y.clock.advance(3000);
  assert.deepEqual(await y.lines(), ['them cut: Done, see']);
  assert.match((await y.room.note()) ?? '', /not heard to its end/);
});

test('room.called_off: words that are called off while they are read out make no sound, and nobody waits for the voice', async () => {
  const x = lab();
  const them = await talks(x);
  const before = them.played;
  let goOn = (): void => undefined;
  x.reading = new Promise<void>((resolve) => {
    goOn = resolve;
  });
  const cut = new AbortController();
  const came: boolean[] = [];
  void x.room.say({ key: 'b1', text: "That's set." }, cut.signal).then((isOut) => came.push(isOut));
  await x.clock.advance(0);
  assert.deepEqual(came, []);
  cut.abort();
  await x.clock.advance(0);
  assert.deepEqual(came, [false], 'the next order goes on at once');
  goOn();
  await x.clock.advance(0);
  assert.equal(them.played, before);
  // What the voice has made already is not given out either.
  x.room.hold({ words: 'Good.', sound: VOICE, more: {} });
  assert.equal(await x.room.say({ key: 'b2', text: 'Good.' }, AbortSignal.abort()), false);
  assert.equal(them.played, before);
  const isOut = await x.room.say({ key: 'b3', text: 'Anything else?' }, new AbortController().signal);
  assert.deepEqual([isOut, them.played > before], [true, true]);
});

test('room.deleted_voice: a forgotten room cannot replay even a previously cached sentence', async () => {
  const x = lab();
  await talks(x);
  const text = 'I have the details.';
  await x.room.reads(text);
  x.room.forget();
  await assert.rejects(x.room.reads(text));
  await assert.rejects(x.room.reads('Hi there.'));
});

test('room.opening: the first pause is not permission to talk over an unrecognised menu', async () => {
  const x = lab(true);
  const them = await talks(x);
  them.speaks(VOICE, NOTHING);
  await x.clock.advance(3000);
  const began = async (): Promise<boolean> =>
    (await x.room.news(0, AbortSignal.abort())).some((n) => n.is === 'begins');
  assert.equal(await began(), false);
  x.ears[0]?.heard('For tables, press two.', true);
  await x.clock.advance(9000);
  assert.equal(await began(), false);
  assert.deepEqual(await x.lines(), ['them said: For tables, press two.']);
});
