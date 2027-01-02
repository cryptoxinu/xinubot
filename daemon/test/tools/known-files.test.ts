import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { AttachmentBlock, Labels, Origin } from '@xinu/proto';
import { registerFacts } from '../../src/policy/registries.ts';
import { placedName } from '../../src/tools/files/attachments.ts';
import { sha256 } from '../../src/tools/files/hash.ts';
import { type CoreTools, coreTools, words } from '../support/core-tools.ts';
import { type AtWork, type EngineTest, atWork } from '../support/engine-start.ts';
import { fakeModule } from '../support/fake-start.ts';
import { pngOf } from '../support/picture.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import { fakeTool, words as saying } from '../support/tool-start.ts';

const PICTURE = pngOf(4, 3);
const SAME = sha256(PICTURE);
const NOBODYS = 'f'.repeat(64);
const LONG = `The rent is due. ${'It is a long lease. '.repeat(1_000)}`;

/** What one space holds the picture for. */
interface Side {
  space: string;
  origin: Origin;
  labels: Labels;
}
const OURS: Side = {
  ...{ space: 'work', origin: 'agent' },
  labels: { ...NO_LABELS, spaces: ['work'], private: true, privateSources: ['mail:box'] },
};
const THEIRS: Side = {
  ...{ space: 'personal', origin: 'untrusted' },
  labels: { ...NO_LABELS, spaces: ['personal'], untrusted: true },
};

const run = (x: CoreTools, space: string): Promise<AtWork> => x.p.atWork({ thread: x.p.thread(space) });

/** A run of this space gets the picture by a tool. */
async function brings(x: CoreTools, { space, origin, labels }: Side): Promise<string> {
  const w = await run(x, space);
  await x.placed(w, 'pic.png', PICTURE, { origin, labels });
  const c = await x.call(w, 'files', { op: 'read', path: 'pic.png' });
  assert.equal(c.isError, false, words(c));
  await w.end();
  return w.run.threadId;
}
/** What a new conversation of this space gets when it reads this: the labels it brings with it, or the words of a no. */
async function sees(x: CoreTools, space: string, path = SAME): Promise<unknown> {
  const w = await run(x, space);
  const c = await x.call(w, 'files', { op: 'read', path });
  await w.end();
  if (c.isError) return words(c);
  return { space, origin: c.origin, labels: x.labels.read(w.run.threadId).labels };
}
/** The owner sends the file into this conversation, and a run takes it in. */
async function sends(
  x: CoreTools,
  thread: string,
  data: Buffer,
  by = x.p.phone,
): Promise<{ w: AtWork; path: string }> {
  const labels = { ...NO_LABELS, untrusted: true };
  const about = { mediaType: 'application/octet-stream', origin: 'owner', labels } as const;
  const { sha256: blob } = x.p.tx((t) => x.p.port('blobs').putIn(t, data, about));
  const file: AttachmentBlock = {
    ...{ type: 'attachment', blob, name: 'mine.txt', mediaType: 'text/plain' },
    ...{ size: data.length, inputKind: 'attached' },
  };
  const w = await atWork(x.p as unknown as EngineTest, () => x.p.say(thread, [file], by));
  return { w, path: `in/${placedName(file)}` };
}

test('known_files.sides: each space knows the same bytes as what it got them as, whoever had them first', async (t) => {
  for (const [first, second] of [
    [OURS, THEIRS],
    [THEIRS, OURS],
  ] as const)
    await t.test(`${first.space} first`, async (t) => {
      const x = await coreTools(t);
      const unknown = await sees(x, second.space, NOBODYS);
      assert.match(String(unknown), /^not_found: there is no such file/);

      await brings(x, first);
      assert.deepEqual(await sees(x, first.space), first);
      assert.equal(await sees(x, second.space), unknown, 'as bytes that nobody has');

      await brings(x, second);
      assert.deepEqual(await sees(x, second.space), second);
      assert.deepEqual(await sees(x, first.space), first, 'the other one has it too now');

      // One side lets it go, and nothing changes for the other.
      const gone = (space: string): unknown =>
        x.p.tx((tx) =>
          tx.prepare('DELETE FROM steps WHERE run_id IN (SELECT id FROM runs WHERE space = ?)').run([space]),
        );
      gone(first.space);
      assert.deepEqual(await sees(x, second.space), second);
      assert.equal(await sees(x, first.space), unknown);
    });
});

test('known_files.sent: a file that the owner sent is of the space it was sent into, whoever had it first', async (t) => {
  const letter = Buffer.from('Dear tenant, the rent goes up.');
  const about = (space: string): unknown => ({
    ...{ space, origin: 'owner' },
    labels: { ...NO_LABELS, spaces: [space], untrusted: true },
  });
  for (const isFirst of [true, false])
    await t.test(isFirst ? 'it came first' : 'a tool of another space had it before', async (t) => {
      const x = await coreTools(t);
      const digest = sha256(letter);
      const elsewhere = (): string => {
        const labels = OURS.labels;
        return x.p.tx((tx) =>
          x.p.port('blobs').putIn(tx, letter, { mediaType: 'text/plain', origin: 'agent', labels }),
        ).sha256;
      };
      if (!isFirst) elsewhere();
      const thread = x.p.thread('personal');
      const { w, path } = await sends(x, thread, letter);
      if (isFirst) elsewhere();
      for (const at of [path, digest]) {
        const c = await x.call(w, 'files', { op: 'read', path: at });
        assert.match(words(c), /the rent goes up/);
        assert.deepEqual(
          { space: 'personal', origin: c.origin, labels: x.labels.read(thread).labels },
          about('personal'),
        );
      }
      await w.end();
      assert.deepEqual(await sees(x, 'personal', digest), about('personal'), 'another talk of the space');
      assert.equal(await sees(x, 'work', digest), await sees(x, 'work', NOBODYS));
    });
});

test('known_files.private: what one device alone is shown is there for no other conversation', async (t) => {
  const x = await coreTools(t);
  const thread = await brings(x, OURS);
  const privateTo = (id: string, device: string): unknown =>
    x.p.tx((tx) => tx.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([device, id]));
  privateTo(thread, 'dev_a');
  assert.equal(await sees(x, 'work'), await sees(x, 'work', NOBODYS));

  const reads = async (device: string): Promise<boolean> => {
    const id = x.p.thread('work');
    privateTo(id, device);
    const w = await x.p.atWork({ thread: id });
    const c = await x.call(w, 'files', { op: 'read', path: SAME });
    await w.end();
    return !c.isError;
  };
  // A bot that is asked from there works in a conversation of its own for the same device.
  assert.deepEqual([await reads('dev_b'), await reads('dev_a')], [false, true]);
});

/** Text of somebody else, but in a folder that the owner opened (R-535). */
const ownIn = (folder: string): Labels => ({
  ...{ ...NO_LABELS, private: true, untrusted: true, ownFiles: true },
  privateSources: [`folder:${folder}`],
});

test('known_files.outside: a file on the Mac is no word of the owner because they sent the same bytes', async (t) => {
  const x = await coreTools(t);
  const text = 'Pay the rent.';
  const path = x.put('papers/note.txt', text);
  const folder = await x.addFolder(`${x.owner}/papers`, 'read');
  const outside = {
    ...{ space: 'work', origin: 'untrusted' },
    labels: ownIn(folder),
  };
  assert.deepEqual(await sees(x, 'work', path), outside);
  await (await sends(x, x.p.thread('work'), Buffer.from(text))).w.end();
  assert.deepEqual(await sees(x, 'work', path), outside);
});

test('known_files.card: a card that shows a file has its labels, though the conversation has not read it', async (t) => {
  const x = await coreTools(t);
  const text = 'A letter of somebody else.';
  const path = x.put('papers/letter.txt', text);
  const folder = await x.addFolder(`${x.owner}/papers`, 'read');
  const w = await run(x, 'work');
  const c = await x.call(w, 'send_card', { op: 'file', path });
  assert.equal(c.isError, false, words(c));
  await w.end();
  assert.deepEqual(await sees(x, 'work', sha256(Buffer.from(text))), {
    ...{ space: 'work', origin: 'untrusted' },
    labels: ownIn(folder),
  });
});

test("known_files.device: a file is the owner's only from a device that is theirs", async (t) => {
  const x = await coreTools(t);
  const letter = Buffer.from('Start this for me.');
  const digest = sha256(letter);
  const other = x.p.device('another phone');
  await (await sends(x, x.p.thread('work'), letter, other)).w.end();
  const origin = async (): Promise<unknown> =>
    ((await sees(x, 'work', digest)) as { origin?: Origin }).origin;
  const set = (columns: string, ...values: (string | number)[]): unknown =>
    x.p.tx((tx) => tx.prepare(`UPDATE devices SET ${columns} WHERE id = ?`).run([...values, other.deviceId]));
  assert.equal(await origin(), 'owner');
  set('let_in_by = ?, vouched_at = NULL', x.p.phone.deviceId);
  assert.equal(await origin(), 'untrusted', 'while the owner has not said whose it is');
  set('vouched_at = ?', x.p.clock.now());
  assert.equal(await origin(), 'owner');
  set('disowned_at = ?', x.p.clock.now());
  assert.equal(await origin(), 'untrusted', 'the owner said that it was not them');
});

/** A tool as a connector is one: it names a file in words, or answers at length. */
async function withPost(t: TestContext): Promise<CoreTools> {
  const labels = { ...THEIRS.labels, spaces: ['work'] };
  const post = fakeTool('post', {
    letter: {
      does: async (_, ctx) => {
        // eslint-disable-next-line @typescript-eslint/require-await -- the store takes a stream
        const bytes = (async function* () {
          yield Buffer.from('a letter');
        })();
        const about = { mediaType: 'text/plain', origin: 'untrusted', labels, maxBytes: 100 } as const;
        const { sha256: blob } = await ctx.blobs.put(bytes, about);
        return saying(`It is kept as the blob ${blob}.`, { origin: 'untrusted', labels, files: [blob] });
      },
    },
    lease: { does: () => saying(LONG, { origin: 'untrusted', labels }) },
  });
  const module = fakeModule('post', {
    wire(h) {
      h.extend('toolRegistry', (r) => {
        r.register(post);
      });
      registerFacts('post', '*', []);
    },
  });
  return coreTools(t, { more: () => [module] });
}

test('known_files.step: a file that a result names, and the whole of a long one, are there as long as their step', async (t) => {
  const x = await withPost(t);
  for (const [op, says] of [
    ['letter', /a letter/],
    ['lease', /The rent is due\./],
  ] as const) {
    const w = await run(x, 'work');
    const c = await x.call(w, 'post', { op });
    await w.end();
    const [, file = ''] = /(?:the blob|is the file) ([0-9a-f]{64})/.exec(words(c)) ?? assert.fail(words(c));
    const next = await run(x, 'work');
    const again = await x.call(next, 'files', { op: 'read', path: file });
    assert.match(words(again), says);
    assert.equal(again.origin, 'untrusted');
    assert.equal(x.labels.read(next.run.threadId).labels.untrusted, true);
    await next.end();
    const refs = (): unknown =>
      x.p.read((r) => r.prepare('SELECT refs FROM blobs WHERE sha256 = ?').get([file]))?.['refs'];
    assert.equal(refs(), 1, 'the step keeps it');
    assert.equal(await sees(x, 'personal', file), await sees(x, 'personal', NOBODYS));

    x.p.tx((tx) => tx.prepare('DELETE FROM steps WHERE id = ?').run([c.stepId]));
    assert.equal(await sees(x, 'work', file), await sees(x, 'work', NOBODYS), op);
  }
});
