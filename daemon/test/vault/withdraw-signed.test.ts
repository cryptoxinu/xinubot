import assert from 'node:assert/strict';
import { test } from 'node:test';
import { systemClock } from '../../src/clock.ts';
import { idMaker } from '../../src/ids.ts';
import { finds } from '../support/spellings.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';
import { everywhere, items, says } from './catch-lab.ts';

/*
 * R-545, 5 and 6, for what was asked and allowed: what nobody signed goes, a line of the audit keeps its digest, and what
 * the owner signed stays word for word and is told.
 */

const VALUE = 'Heron#Lamp';
const TOLD = "SELECT thread_id, body FROM cards WHERE kind = 'notice' AND body LIKE '%vault_value_signed%'";
const told = (d: WholeDaemon): string[] =>
  d.rows(TOLD).map((x) => (JSON.parse(String(x['body'])) as { text: string }).text);

test('a sheet that waits and a line of the audit lose it, and the chain of the audit holds (R-545)', async (t) => {
  const d = await wholeDaemon(t, [says('Kept.')], { spaces: ['personal', 'work'] });
  const newId = idMaker(systemClock);
  const audit = d.host.port('audit');
  d.store.tx((x) => {
    const sheet = x.prepare(
      `INSERT INTO mandate_drafts (id, mandate_id, bot, space, why, base_revision, draft, labels, untrusted, state,
         created_at) VALUES (?, 'mnd_x', 'primary', ?, 'new', 0, ?, '{}', 0, 'lapsed', 0)`,
    );
    sheet.run([newId('prp'), 'personal', JSON.stringify({ offer: { purpose: `opens ${VALUE}` } })]);
    sheet.run([newId('prp'), 'personal', JSON.stringify({ offer: { purpose: 'waters the garden' } })]);
    audit.append(x, { kind: 'search', body: { query: `what is ${VALUE}` } });
    audit.append(x, { kind: 'search', body: { query: 'what is a heron' } });
  });
  assert.ok(finds(VALUE, await everywhere(d)).length > 0);
  await d.ask(await d.thread(), `my netflix password is ${VALUE}`);
  assert.equal(items(d).length, 1, d.lines.slice(-5).join(''));
  assert.deepEqual(finds(VALUE, await everywhere(d)), []);
  assert.deepEqual(
    d.rows('SELECT draft FROM mandate_drafts').map((x) => String(x['draft']).includes('garden')),
    [true],
  );
  const searches = d.rows("SELECT body, salt FROM audit_log WHERE kind = 'search' ORDER BY n");
  assert.match(String(searches[0]?.['body']), /^\{"purged":"tmb_\w+"\}$/);
  assert.equal(searches[0]?.['salt'], '');
  assert.match(String(searches[1]?.['body']), /what is a heron/);
  assert.deepEqual(d.host.port('auditLog').verify(), { ok: true });
  assert.deepEqual(told(d), []);
});

test('a line of the audit about another space keeps its words (R-545)', async (t) => {
  const d = await wholeDaemon(t, [says('Kept.')], { spaces: ['personal', 'work'] });
  const { thread } = await d.phone.change('POST', '/threads', { bot: 'primary', space: 'work' });
  const threadId = (thread as { id: string }).id;
  d.store.tx((x) =>
    d.host.port('audit').append(x, { kind: 'search', body: { query: `what is ${VALUE}`, threadId } }),
  );
  await d.ask(await d.thread(), `my netflix password is ${VALUE}`);
  assert.equal(items(d).length, 1, d.lines.slice(-5).join(''));
  assert.match(
    String(d.rows("SELECT body FROM audit_log WHERE kind = 'search'")[0]?.['body']),
    /what is Heron#Lamp/,
  );
});

/** What the owner signed, with a word in it. */
function allowed(d: WholeDaemon, space: string, word: string): void {
  const newId = idMaker(systemClock);
  d.store.tx((x) => {
    const grant = x.prepare(
      `INSERT INTO grants (id, tool, operation, subject, bot, space, covers_tainted, covers_disclosure, scope, state, uses,
         issued_at, not_after, device_id, body, key_id, signature, binding, created_at)
       VALUES (?, 'post', 'send', ?, 'primary', ?, 0, 0, 'standing', 'revoked', 0, 0, 1, 'dev_x', ?, 'k', 'x', 1, 0)`,
    );
    for (let i = 0; i < 2; i++) {
      const subject = JSON.stringify({ kind: 'exact', to: word });
      grant.run([newId('grt'), subject, space, JSON.stringify({ subject })]);
    }
    x.prepare(
      `INSERT INTO folders (id, space, label, path, opened_by, access, device_id, body, key_id, signature, revoked_at,
         created_at) VALUES (?, ?, 'Papers', ?, 'daemon', 'read', 'dev_x', '{}', 'k', 'x', 1, 0)`,
    ).run([newId('fld'), space, `/papers/${word}`]);
  });
}
const signedOf = (d: WholeDaemon): string =>
  JSON.stringify([
    d.rows('SELECT id, subject, body FROM grants ORDER BY id'),
    d.rows('SELECT id, path FROM folders ORDER BY id'),
  ]);

test('what the owner signed stays word for word, and they are told where the value still stands (R-545)', async (t) => {
  const d = await wholeDaemon(t, [says('Kept.')]);
  allowed(d, 'personal', VALUE);
  const before = signedOf(d);
  const thread = await d.thread();
  await d.ask(thread, `my netflix password is ${VALUE}`);
  assert.equal(items(d).length, 1, d.lines.slice(-5).join(''));
  assert.equal(signedOf(d), before);
  const [text = '', ...more] = told(d);
  assert.deepEqual(more, [], 'once for all of them');
  assert.match(
    text,
    /in what you signed: permissions and a folder that you opened\. It stays there word for word/,
  );
  assert.doesNotMatch(text, /Heron/);
  assert.equal(d.rows(TOLD)[0]?.['thread_id'], thread);
});

test('nothing is said of what was signed in another space, or of an ordinary word in it (R-545)', async (t) => {
  const d = await wholeDaemon(t, [says('Kept.'), says('Kept.')], { spaces: ['personal', 'work'] });
  allowed(d, 'work', VALUE);
  allowed(d, 'personal', 'marigold');
  await d.ask(await d.thread(), `my netflix password is ${VALUE}`);
  await d.ask(await d.thread(), 'my spotify password is marigold');
  assert.equal(items(d).length, 2, d.lines.slice(-5).join(''));
  assert.deepEqual(told(d), []);
});
