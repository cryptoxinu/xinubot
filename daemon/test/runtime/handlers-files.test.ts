import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MessageBlock } from '@xinu/proto';
import { registerTurnHandler } from '../../src/runtime/turn-handlers.ts';
import { NONE } from '../../src/tools/labels.ts';
import { loopLab, says } from '../support/loop-lab.ts';
import { DEVICE, typed } from '../support/temp-store.ts';

test('handlers.files: who asks for files hears of every message, who asks for pictures of those alone, and the others of words', async (t) => {
  const asked: string[] = [];
  const x = await loopLab(t, [], {
    extend() {
      const passes = (name: string, order: number, o = {}): void => {
        registerTurnHandler(
          name,
          order,
          (m) => {
            asked.push(`${name}: ${m.words}, ${m.hasFile ?? false}, ${m.pictures?.length ?? 0}`);
            return 'pass';
          },
          o,
        );
      };
      passes('files', 1, { files: true });
      passes('words', 2);
      passes('pictures', 3, { pictures: true });
    },
    prepare: (tx) => {
      tx.prepare(
        `INSERT INTO devices (id, name, kind, host_installed, state, sign_pub, sign_key_id, namespaces, capabilities,
           last_seen_at, created_at) VALUES (?, 'd', 'phone', 0, 'enrolled', 'own', 'own', '[]', '[]', 1, 1)`,
      ).run([DEVICE]);
    },
  });
  async function* bytes(text: string) {
    yield await Promise.resolve(new TextEncoder().encode(text));
  }
  const file = async (name: string, mediaType: string): Promise<MessageBlock> => {
    const about = { mediaType, origin: 'owner', labels: NONE, maxBytes: 1_000 } as const;
    const { sha256 } = await x.h.port('blobs').put(bytes(name), about);
    return { type: 'attachment', inputKind: 'attached', blob: sha256, name, mediaType, size: name.length };
  };
  const [note, photo] = [await file('note.txt', 'text/plain'), await file('photo.png', 'image/png')];
  const heard = async (...blocks: MessageBlock[]): Promise<string[]> => {
    asked.length = 0;
    x.script.add(says('ok'));
    await x.sendBlocks(x.thread(), blocks);
    return [...asked];
  };

  assert.deepEqual(await heard(...typed('Hello')), ['files: Hello, false, 0', 'words: Hello, false, 0']);
  assert.deepEqual(await heard(...typed('Look'), note), ['files: Look, true, 0']);
  assert.deepEqual(await heard(...typed('Look'), photo), ['files: Look, true, 1', 'pictures: Look, true, 1']);
  assert.deepEqual(await heard(photo), ['files: , true, 1', 'pictures: , true, 1']);
  assert.deepEqual(await heard(...typed('Look'), photo, note), ['files: Look, true, 0']);
  assert.deepEqual(await heard(note), [], 'nothing of the owner stands in it');
});
