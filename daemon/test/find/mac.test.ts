import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FilesCard, MacFileRequest, PolicyPendingAnswer } from '@xinu/proto';
import { allow, call, notesDesk, opened, says, type NotesDesk } from '../support/fake-notes.ts';
import { until } from '../support/scripted-client.ts';

const selection = 'B05A9186-6D89-41BE-BA1A-88022C87A42B';
const find = async (x: NotesDesk) => {
  x.next.push(call('find_file', { op: 'search', query: { words: ['dahlia'] } }), says('Here is the search.'));
  const chat = await x.d.thread();
  assert.equal(await x.d.ask(chat, 'Find my dahlia file.'), 'succeeded', x.d.lines.slice(-4).join(''));
  const card = () => {
    const row = x.d.rows("SELECT id,body FROM cards WHERE kind='files' AND thread_id=?", chat)[0];
    assert.ok(row, 'the file search is reachable');
    return { id: String(row['id']), body: JSON.parse(String(row['body'])) as FilesCard };
  };
  return card;
};
async function setting(x: NotesDesk, on = true, space = 'personal') {
  const value = on ? { selection, folders: [{ name: 'Garden', space }] } : null;
  const items = [{ kind: 'thing_setting', key: 'mac-folders:' + x.mac.device.id, value }];
  const pending = (await x.d.phone.change('POST', '/policy/pending', {
    items,
  })) as unknown as PolicyPendingAnswer;
  if (on) await allow(x, pending);
  else assert.equal(pending.inForce, true);
}
async function offline(x: NotesDesk) {
  const mac = x.mac.device;
  mac.drop();
  await until(() => !x.d.host.port('presence').connected(mac.id), 'Mac went offline');
}
test('find.mac.offered: an owner Mac is off at first, gets one invitation and can decline it', async (t) => {
  const x = await notesDesk(t);
  const card = await find(x);
  const offer = card().body.looked.find((p) => p.mac === x.mac.device.id);
  assert.equal(offer?.state, 'not_allowed_yet');
  assert.equal(
    (await find(x))().body.looked.some((p) => p.mac),
    false,
  );
  await x.d.phone.answer(card().id, { action: 'no_mac' });
  assert.equal(
    x.d.rows('SELECT file_offer_at FROM devices WHERE id=?', x.mac.device.id)[0]?.['file_offer_at'],
    -1,
  );
  assert.equal(
    card().body.looked.some((p) => p.mac),
    false,
  );
});

test('find.mac.offline and pending: a signed Mac comes back, only the pick gets the bytes', async (t) => {
  const x = await notesDesk(t);
  const { d } = x;
  const m = x.mac.device;
  await setting(x);
  await offline(x);
  const card = await find(x);
  const away = card().body.looked.find((p) => p.mac === m.id);
  assert.equal(away?.state, 'offline');
  assert.equal(away.waiting, true);
  const seen = d.script.seen.length;
  const frames = () => m.frames('files.request');
  async function next(n: number, what: string) {
    await until(() => frames().length > n, what);
    const ask = frames()[n]?.frame['payload'] as unknown as MacFileRequest;
    assert.equal(ask.what, what);
    assert.equal(ask.selection, selection);
    assert.equal(ask.space, 'personal');
    return ask;
  }
  await opened(d, m);
  const { askId, words } = await next(0, 'find');
  assert.deepEqual(words, ['dahlia']);
  await assert.rejects(d.phone.call('POST', '/files/answers', { askId }), { code: 'not_found' });
  const hit = {
    ref: 'one',
    name: 'Dahlia.txt',
    version: 'one',
    size: 5,
    modified: 1,
    mediaType: 'text/plain',
    inText: false,
  };
  await m.call('POST', '/files/answers', { askId, matches: [hit] });
  await assert.rejects(m.call('POST', '/files/answers', { askId }), { code: 'not_found' });
  await until(() => card().body.candidates.length === 1, 'a result in the same conversation');
  assert.equal(
    d.rows("SELECT labels ->> 'untrusted' AS marked FROM cards WHERE id=?", card().id)[0]?.['marked'],
    1,
  );
  assert.equal(d.script.seen.length, seen);
  assert.equal(frames().length, 1);
  const old = card().body.candidates[0]?.id ?? '';
  await d.phone.answer(card().id, { action: 'pick', candidate: old });
  const moved = await next(1, 'check');
  await m.call('POST', '/files/answers', { askId: moved.askId, reason: 'changed' });
  const retry = await next(2, 'find');
  assert.deepEqual(retry.words, words);
  await m.call('POST', '/files/answers', { askId: retry.askId, matches: [hit] });
  await until(() => card().body.candidates[0]?.id.startsWith('3-') === true, 'a new choice');
  assert.match(card().body.problem ?? '', /changed/);
  assert.equal(card().body.candidates.length, 1);
  assert.equal(d.script.seen.length, seen);
  await d.phone.answer(card().id, { action: 'pick', candidate: card().body.candidates[0]?.id ?? '' });
  const check = await next(3, 'check');
  assert.equal(check.ref, 'one');
  await m.call('POST', '/files/answers', { askId: check.askId, matches: [hit] });
  const send = await next(4, 'send');
  assert.equal(send.ref, 'one');
  const kept = await m.raw('POST', '/blobs', new TextEncoder().encode('plant'), {
    headers: { 'content-type': 'application/octet-stream' },
  });
  const { sha256: blob } = kept.body as { sha256: string };
  await m.call('POST', '/files/answers', { askId: send.askId, blob });
  await until(
    () => d.rows("SELECT id FROM cards WHERE kind='file' AND body ->> 'blob'=?", blob).length === 1,
    'the file was handed over',
  );
});

test('find.mac.switch: another space is invisible and switching off cancels queued work', async (t) => {
  const x = await notesDesk(t);
  await offline(x);
  await setting(x, true, 'work');
  assert.equal(
    (await find(x))().body.looked.some((p) => p.mac),
    false,
  );
  await setting(x);
  const card = await find(x);
  assert.ok(card().body.looked.some((p) => p.waiting));
  await setting(x, false);
  assert.equal(
    card().body.looked.some((p) => p.waiting),
    false,
  );
  assert.match(card().body.problem ?? '', /access/);
  assert.equal(
    x.d.rows("SELECT id FROM find_picks WHERE json_extract(candidates,'$.later') IS NOT NULL").length,
    0,
  );
});

test('find.mac.expired: after a week the stored search is dropped before asking the Mac', async (t) => {
  const x = await notesDesk(t);
  await setting(x);
  await offline(x);
  const card = await find(x);
  assert.ok(card().body.looked.some((p) => p.waiting));
  x.d.setClock(7 * 24 * 60 * 60_000 + 1);
  await opened(x.d, x.mac.device);
  assert.equal(
    card().body.looked.some((p) => p.waiting),
    false,
  );
  assert.match(card().body.problem ?? '', /week/);
  assert.equal(
    x.d.rows("SELECT id FROM find_picks WHERE json_extract(candidates,'$.later') IS NOT NULL").length,
    0,
  );
  assert.equal(x.mac.device.frames('files.request').length, 0);
});

test('find.mac.empty: coming back without a match updates the same card without a model call', async (t) => {
  const x = await notesDesk(t);
  await setting(x);
  await offline(x);
  const card = await find(x);
  const before = card().id;
  const calls = x.d.script.seen.length;
  const m = x.mac.device;
  await opened(x.d, m);
  await until(() => m.frames('files.request').length === 1, 'asked once');
  const q = m.frames('files.request')[0]?.frame['payload'] as unknown as MacFileRequest;
  await m.call('POST', '/files/answers', { askId: q.askId, matches: [] });
  await until(
    () => card().body.looked.some((p) => p.mac === m.id && p.state === 'searched'),
    'answer on card',
  );
  assert.equal(card().id, before);
  assert.match(card().body.problem ?? '', /no match/);
  assert.equal(
    card().body.looked.some((p) => p.waiting),
    false,
  );
  assert.equal(x.d.script.seen.length, calls);
});

test('find.mac.limit: only five searches in a space wait at once and the owner can stop one', async (t) => {
  const x = await notesDesk(t);
  await setting(x);
  await offline(x);
  const first = await find(x);
  for (let i = 1; i < 5; i++) assert.ok((await find(x))().body.looked.some((p) => p.waiting));
  const sixth = await find(x);
  assert.equal(sixth().body.looked.find((p) => p.mac === x.mac.device.id)?.waiting, false);
  await x.d.phone.answer(sixth().id, { action: 'look_when_on' });
  assert.match(sixth().body.problem ?? '', /Five searches/);
  await x.d.phone.answer(first().id, { action: 'none' });
  await x.d.phone.answer(sixth().id, { action: 'look_when_on' });
  assert.ok(sixth().body.looked.some((p) => p.waiting));
});

test('find.mac.late: only the signed Mac is asked and a late match cannot restore a cancelled search', async (t) => {
  const x = await notesDesk(t);
  const other = await x.another(false);
  const m = x.mac.device;
  await setting(x);
  await offline(x);
  const card = await find(x);
  assert.equal(
    card().body.looked.some((p) => p.mac === other.device.id),
    false,
  );
  await opened(x.d, m);
  await until(() => m.frames('files.request').length === 1, 'reconnected Mac asked');
  const request = m.frames('files.request')[0]?.frame['payload'] as unknown as MacFileRequest;
  await setting(x, false);
  const before = card();
  await m.call('POST', '/files/answers', {
    askId: request.askId,
    matches: [
      {
        ref: 'one',
        name: 'Dahlia.txt',
        size: 3,
        modified: 1,
        version: 'one',
        mediaType: 'text/plain',
        inText: false,
      },
    ],
  });
  await m.sync();
  assert.deepEqual(card(), before);
  assert.equal(other.device.frames('files.request').length, 0);
  assert.equal(
    x.d.rows("SELECT id FROM find_picks WHERE json_extract(candidates,'$.later') IS NOT NULL").length,
    0,
  );
});
