import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject, OwnerSigned, ReleaseEntry } from '@xinu/proto';
import { newKey } from '@xinu/proto/keys';
import { canonicalJson } from '@xinu/proto/signing';
import { DeskRefusal, FakeUpdateDesk } from '../support/fake-update-desk.ts';
import { tempRoot } from '../support/temp-store.ts';

interface Word {
  kind?: 'release' | 'rollback';
  key?: 'request';
  again?: true;
  spaced?: true;
  lasts?: number;
  change?: JsonObject;
}
interface Step {
  call: 'order' | 'verify' | 'install' | 'back' | 'revoke' | 'wait' | 'login';
  word?: Word;
  release?: Partial<ReleaseEntry>;
  digest?: string;
  seconds?: number;
  night?: number;
  on?: boolean;
  reason?: string | null;
}
const script = JSON.parse(readFileSync(join(import.meta.dirname, 'update-parity.json'), 'utf8')) as {
  release: Omit<ReleaseEntry, 'sha256' | 'size'>;
  codes: Record<string, string>;
  cases: { name: string; previous?: string; steps: Step[] }[];
};

test('fake-parity: the stand-in for updates takes the words that Xinu Host takes, and no other', (t) => {
  const staging = dirname(tempRoot(t));
  const image = Buffer.from('a build');
  const sha256 = createHash('sha256').update(image).digest('hex');
  writeFileSync(join(staging, sha256), image);
  const entry: ReleaseEntry = { ...script.release, sha256, size: image.length };
  assert.ok(script.cases.length > 25);
  for (const c of script.cases) {
    let now = 1_000_000;
    let isAllowed = true;
    const [approve, request] = [newKey(), newKey()];
    let isRevoked = false;
    let last: OwnerSigned | null = null;
    const desk = new FakeUpdateDesk({
      ...{ bundleId: entry.bundleId, macos: '27.1', staging, now: () => now },
      ...{ version: () => '1.0.0', previous: () => c.previous ?? null },
      startsAtLogin: () => isAllowed,
      key: (id) =>
        id === approve.keyId && !isRevoked ? { pub: approve.publicKey, deviceId: 'dev_phone' } : null,
    });
    desk.noteEpoch(7);
    const word = (w: Word, kind: 'release' | 'rollback'): OwnerSigned => {
      if (w.again === true && last !== null) return last;
      const { version, commit } = entry;
      const about =
        (w.kind ?? kind) === 'release'
          ? { kind: 'release', version, commit, digest: sha256 }
          : { kind: 'rollback', version: '0.9.0' };
      const body = canonicalJson({
        ...{
          v: 1,
          epoch: 7,
          deviceId: 'dev_phone',
          nonce: randomUUID(),
          expiresAt: now + (w.lasts ?? 60_000),
        },
        ...about,
        ...w.change,
      });
      const signature = (w.key === 'request' ? request : approve).sign(body);
      last = { keyId: approve.keyId, signature, body: w.spaced === true ? `${body} ` : body };
      return last;
    };
    for (const [n, s] of c.steps.entries()) {
      const done = (): unknown => {
        if (s.call === 'revoke') return (isRevoked = true);
        if (s.call === 'wait') return (now += (s.seconds ?? 0) * 1000);
        if (s.call === 'login') return (isAllowed = s.on === true);
        if (s.call === 'verify') return desk.verify(s.digest ?? sha256);
        if (s.call === 'install') return desk.install(s.digest ?? sha256);
        if (s.call === 'back') return desk.back(word(s.word ?? {}, 'rollback'));
        const night = s.night === undefined ? undefined : now + s.night * 1000;
        return desk.order(word(s.word ?? {}, 'release'), { ...entry, ...s.release }, night);
      };
      const at = `${c.name}, step ${n}`;
      const { reason } = s;
      if (reason === undefined || reason === null) assert.doesNotThrow(done, at);
      else
        assert.throws(
          done,
          (e) => e instanceof DeskRefusal && e.reason === reason && e.code === script.codes[reason],
          at,
        );
    }
  }
});
