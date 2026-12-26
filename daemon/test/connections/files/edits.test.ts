import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sam } from '../../support/fake-auth/profiles.ts';
import { filesLab } from '../../support/files-lab.ts';

const WRITES = {
  google: [
    'https://www.googleapis.com/auth/drive.readonly',
    'https://www.googleapis.com/auth/spreadsheets',
    'https://www.googleapis.com/auth/drive.file',
  ],
  microsoft: ['Files.Read', 'Files.ReadWrite'],
};

test('files.edits: the owner lets bots edit with a sign-in of its own, and takes it back at once', async (t) => {
  const x = await filesLab(t);
  for (const suite of ['google', 'microsoft'] as const) {
    const a = await x.joined(suite);
    const part = async () => (await x.view(a.root)).parts?.find((p) => p.id === a.id);
    const at = x.auth[suite];
    assert.deepEqual([(await part())?.edits, x.cloud.mayWrite(a)], ['off', false]);
    // Only what the new rule needs is asked for, beside what the account had.
    const signIn = async (untick: string[] = []) => {
      const { url } = await x.open(a.id, { use: 'read_write' });
      return x.finish(a.id, at.consent(url, { as: sam, untick }));
    };
    await assert.rejects(signIn([WRITES[suite][1] ?? '']));
    assert.deepEqual(
      [(await part())?.edits, x.cloud.mayWrite(a)],
      ['off', false],
      'the service did not allow it',
    );
    assert.equal((await signIn()).status, 'connected');
    const scopes = at.grants.at(-1)?.scopes ?? [];
    for (const s of WRITES[suite]) assert.ok(scopes.includes(s), s);
    assert.deepEqual([(await part())?.edits, x.cloud.mayWrite(a)], ['on', true]);
    assert.equal(x.cloud.mayWrite({ ...a, space: 'work' }), false, 'a bot of another space');

    await x.transient('POST /accounts/{id}/reauth', a.id, { mode: 'check', use: 'read' });
    assert.deepEqual([(await part())?.edits, x.cloud.mayWrite(a)], ['off', false]);
    assert.equal((await part())?.words, 'working', 'it reads on');
  }
});
