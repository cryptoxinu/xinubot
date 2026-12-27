import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject, PrepareAnswer } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { onSent } from '../../src/outbound/senders.ts';
import { MIRA, NORA, type OutboundTest, UNDO_MS, codeOf, outboundStart } from '../support/outbound-start.ts';
import { fakeModule } from '../support/fake-start.ts';
import { rest } from '../support/engine-start.ts';
import { newNonce } from '../support/signer.ts';
import { DEVICE } from '../support/temp-store.ts';

test('outbound.once: what is on the card goes out, once, with its signature block, and only after the undo time', async (t) => {
  const told: string[] = [];
  const x = await outboundStart(t, {
    modules: [
      fakeModule('listener', {
        wire() {
          onSent((_, d, how) => void told.push(`${d.id} ${how}`));
          onSent(() => {
            throw new Error('a listener that fails');
          });
        },
      }),
    ],
  });
  const d = await x.mail();
  assert.deepEqual(x.states(d), ['open', null, 'open']);
  assert.equal(x.known(d, MIRA), false);
  const words = 'The plan comes tomorrow.\n\nCheers,\nSam';
  const p = await x.prepare(d, { text: words });
  const { body } = x.card(d);
  assert.deepEqual([body.text, body.rev, body.state, body.actionId], [words, 2, 'prepared', p.actionId]);
  const whole = `${words}\n\n${String(x.channel.block)}`;
  assert.equal(p.content.payloadSha256, sha256Hex(whole), 'the owner signs the text with its block');
  assert.deepEqual(p.content.target, body.target);
  assert.ok(p.choices.includes('once'));
  assert.equal(p.expiresAt, x.clock.now() + 60 * 60_000);
  assert.deepEqual(x.service.texts(), []);

  x.sign(p);
  assert.equal(x.card(d).body.undoUntil, x.clock.now() + UNDO_MS);
  await x.wait(UNDO_MS - 100);
  assert.deepEqual([x.service.texts(), x.states(d)], [[], ['prepared', 'approved', 'open']]);
  await x.wait(200);
  assert.deepEqual(x.service.done, [{ key: p.actionId, text: whole }]);
  assert.deepEqual(x.channel.given, ['approval'], 'the authority goes along');
  assert.deepEqual(x.states(d), ['sent', 'confirmed', 'resolved']);
  assert.equal(x.card(d).resolvedBy, DEVICE);
  assert.equal(x.card(d).body.undoUntil, undefined);
  assert.ok(x.known(d, MIRA), 'the owner has written there now');
  assert.deepEqual(told, [`${d.id} confirmed`]);
  assert.match(x.f.lines.join(''), /outbound\.sent/);
  assert.deepEqual(x.port('styleEvents').counts(d.voice), { sent: 1, unchanged: 0 });

  await x.wait(60 * 60_000);
  await x.crash();
  await x.wait(60_000);
  assert.equal(x.service.done.length, 1, 'nothing sends it again');
  assert.equal(await codeOf(x.tap(d, { action: 'discard', rev: 2 })), 'conflict');
});

test('outbound.untouched: a text that goes as the bot wrote it counts as one that was right', async (t) => {
  const x = await outboundStart(t);
  const d = await x.text();
  assert.equal(x.card(d).body.rev, 1);
  await x.send(d);
  assert.deepEqual(x.service.texts(), [x.shown(d)]);
  assert.equal(x.now(d).rev, 1, 'and is no edit');
  assert.deepEqual(x.port('styleEvents').counts(d.voice), { sent: 1, unchanged: 1 });
  assert.ok(x.known(d, NORA));
});

test('outbound.other_drafts: another draft for the same person says that this one has gone', async (t) => {
  const x = await outboundStart(t);
  const [one, two] = [await x.text(), await x.text()];
  assert.ok(x.now(two).context.flags.includes('other_draft'));
  await x.send(one);
  const { flags, notes } = x.card(two).body;
  assert.deepEqual([flags.includes('you_replied'), flags.includes('other_draft')], [true, false]);
  assert.match(
    notes?.find((n) => n.flag === 'you_replied')?.text ?? '',
    /^You answered this, \w+ \d\d:\d\d\.$/,
  );
});

/** The device signs before receiving any more cards. Its outbox retries the very same bytes. */
function queuedApproval(x: OutboundTest, p: PrepareAnswer): () => void {
  const { actionId, digest, expiresAt, epoch, policyVersion } = p;
  const authority = x.signer.authority('approval', {
    ...{ v: 1, kind: 'approval', actionId, digest, decision: 'once' },
    ...{ expiresAt, epoch, policyVersion, deviceId: DEVICE, nonce: newNonce() },
  });
  return () =>
    x.tx((tx) => x.port('decision').decide(tx, { deviceId: DEVICE, actionId, decision: 'once', authority }));
}

test('outbound.other_drafts: a signature queued before a competing draft needs a fresh review', async (t) => {
  const x = await outboundStart(t);
  const d = await x.mail();
  const p = await x.prepare(d, { op: 'old-send' });
  assert.ok(!p.flags.includes('other_draft'));
  const { actionId, digest } = p;
  const deliver = queuedApproval(x, p);

  await x.mail({ brief: 'another plan' });
  assert.throws(deliver, { code: 'superseded' });
  assert.deepEqual(x.states(d, actionId), ['open', 'superseded', 'open']);
  assert.equal(x.card(d).body.actionId, undefined);
  assert.equal(x.now(d).rev, d.rev);
  await x.crash();
  assert.throws(deliver, { code: 'superseded' });
  assert.equal(x.count('SELECT count(*) FROM approvals WHERE action_id = ?', actionId), 0);
  assert.equal(await codeOf(x.prepare(d, { op: 'old-send' })), 'superseded');
  const fresh = await x.prepare(d);
  assert.notEqual(fresh.actionId, actionId);
  assert.equal(fresh.digest, digest);
  assert.deepEqual(fresh.content, p.content);
  assert.ok(fresh.flags.includes('other_draft'));
  assert.ok(fresh.notes?.some((n) => n.flag === 'other_draft'));
  x.sign(fresh);
  await x.wait(UNDO_MS);
  assert.deepEqual(x.service.done, [{ key: fresh.actionId, text: p.text }]);
});

test('outbound.other_drafts: sending the only competitor invalidates a queued signature', async (t) => {
  const x = await outboundStart(t);
  const [one, two] = [await x.text(), await x.text({ brief: 'meeting place' })];
  assert.notEqual(one.intentId, two.intentId);
  const p = await x.prepare(one, { op: 'before-reply' });
  assert.ok(p.flags.includes('other_draft') && !p.flags.includes('you_replied'));
  const deliver = queuedApproval(x, p);
  const sent = await x.prepare(two, { text: 'Meet me at the side entrance.' });
  assert.deepEqual(x.states(one), ['prepared', 'proposed', 'open']);
  x.sign(sent);
  await x.wait(UNDO_MS);

  assert.throws(deliver, { code: 'superseded' });
  assert.deepEqual(x.states(one, p.actionId), ['open', 'superseded', 'open']);
  assert.deepEqual(x.service.texts(), [sent.text]);
  await x.crash();
  assert.throws(deliver, { code: 'superseded' });
  assert.equal(await codeOf(x.prepare(one, { op: 'before-reply' })), 'superseded');
  const fresh = await x.prepare(one);
  assert.deepEqual(fresh.earlier, [], 'the two messages are not duplicates');
  assert.ok(fresh.flags.includes('you_replied') && !fresh.flags.includes('other_draft'));
  assert.ok(fresh.notes?.some((n) => n.flag === 'you_replied'));
  x.sign(fresh);
  await x.wait(UNDO_MS);
  assert.deepEqual(x.service.texts(), [sent.text, fresh.text]);
});

test('outbound.other_drafts: two replies in one minute need separate reviews', async (t) => {
  const x = await outboundStart(t);
  const pending = await x.text();
  const first = await x.text({ brief: 'meeting place' });
  const second = await x.text({ brief: 'directions' });
  assert.equal(new Set([pending.intentId, first.intentId, second.intentId]).size, 3);
  await x.wait(60_000 - (x.clock.now() % 60_000));
  const sent = await x.send(first, { text: 'Meet me at the side entrance.' });
  const p = await x.prepare(pending, { op: 'between-replies' });
  assert.deepEqual(p.earlier, []);
  assert.ok(p.flags.includes('other_draft') && p.flags.includes('you_replied'));
  const deliver = queuedApproval(x, p);
  const later = await x.prepare(second, { text: 'Take the stairs to the left.' });
  assert.deepEqual(later.earlier, []);
  x.sign(later);
  assert.deepEqual(x.states(pending), ['prepared', 'proposed', 'open']);
  await x.wait(UNDO_MS);

  const { flags, notes } = x.card(pending).body;
  assert.ok(!flags.includes('other_draft'));
  const warning = p.notes?.find((n) => n.flag === 'you_replied');
  assert.ok(warning);
  assert.deepEqual(
    notes?.find((n) => n.flag === 'you_replied'),
    warning,
  );
  assert.throws(deliver, { code: 'superseded' });
  assert.deepEqual(x.states(pending, p.actionId), ['open', 'superseded', 'open']);
  assert.equal(await codeOf(x.prepare(pending, { op: 'between-replies' })), 'superseded');
  const fresh = await x.prepare(pending);
  assert.notEqual(fresh.actionId, p.actionId);
  assert.equal(fresh.digest, p.digest);
  x.sign(fresh);
  await x.wait(UNDO_MS);
  assert.deepEqual(x.service.texts(), [sent.text, later.text, fresh.text]);
});

test('outbound.other_drafts: editing a recipient changes both groups before the next sync', async (t) => {
  const x = await outboundStart(t);
  const d = await x.mail();
  const p = await x.prepare(d, { op: 'before-move' });
  const deliver = queuedApproval(x, p);
  const toKim = { recipients: [{ handle: 'kim@other.example' }] };
  const [moving, left] = [await x.mail(toKim), await x.mail(toKim)];
  const previous = await x.prepare(left);
  assert.ok(previous.flags.includes('other_draft'));
  assert.deepEqual(x.states(d), ['prepared', 'proposed', 'open']);

  const target = { ...(moving.target as JsonObject), to: [MIRA] };
  const text = x.shown(moving);
  const edited = await x.tap(moving, { action: 'edit', rev: moving.rev, text, target });
  assert.throws(deliver, { code: 'superseded' });
  assert.deepEqual(x.states(d, p.actionId), ['open', 'superseded', 'open']);
  assert.equal(await codeOf(x.prepare(d, { op: 'before-move' })), 'superseded');
  assert.deepEqual([edited.state, edited.rev, x.card(edited).body.text], ['open', moving.rev + 1, text]);
  assert.ok(edited.context.flags.includes('other_draft'));
  assert.ok(!x.card(left).body.flags.includes('other_draft'));
  assert.equal(x.now(left).actionId, previous.actionId, 'losing a warning asks nothing new');
  const fresh = await x.prepare(d);
  assert.ok(fresh.flags.includes('other_draft'));
  assert.throws(deliver, { code: 'superseded' });
  x.sign(fresh);
  await x.wait(UNDO_MS);
  assert.deepEqual(x.service.done, [{ key: fresh.actionId, text: fresh.text }]);
});

test('outbound.other_drafts: refreshed thread warnings withdraw only proposals that missed them', async (t) => {
  const x = await outboundStart(t);
  const at = x.clock.now();
  const thread = x.channel.thread('mail', 'work', {
    conversation: 'plans',
    subject: 'The plan',
    people: [MIRA],
    messages: [{ id: 'm1', from: MIRA, at, text: 'When does the plan come?' }],
  });
  const d = await x.mail({ thread });
  const first = await x.prepare(d, { op: 'before-refresh' });
  const messages = x.channel.threads.get('plans')?.messages ?? assert.fail('missing thread');
  messages.push({ id: 'm2', from: MIRA, at: at + 1, text: 'And the keys?' });
  // A repeated Send discovers the message while refreshing the previous proposal.
  const next = await x.prepare(d);
  assert.ok(next.flags.includes('thread_moved'));
  assert.throws(() => x.sign(first), { code: 'superseded' });
  assert.equal(await codeOf(x.prepare(d, { op: 'before-refresh' })), 'superseded');
  const deliver = queuedApproval(x, next);
  await x.port('voices').look(d.id);
  assert.equal(x.now(d).actionId, next.actionId);
  const reply = { id: 'm3', from: null, at: at + 2, text: 'I have the keys.' };
  messages.push(reply);
  await x.port('voices').look(d.id);
  assert.throws(deliver, { code: 'superseded' });
  const replied = await x.prepare(d);
  assert.ok(replied.flags.includes('you_replied'));
  const queued = queuedApproval(x, replied);
  // Correcting the time changes the line on the card, but this is still the same reply.
  reply.at += 60_000;
  await x.port('voices').look(d.id);
  const corrected = x.card(d).body.notes;
  assert.notDeepEqual(corrected, replied.notes);
  assert.equal(x.now(d).actionId, replied.actionId);
  messages.push({ id: 'm4', from: null, at: reply.at, text: 'I found the map too.' });
  await x.port('voices').look(d.id);
  assert.deepEqual(x.card(d).body.notes, corrected);
  assert.throws(queued, { code: 'superseded' });
  const fresh = await x.prepare(d);
  assert.ok(fresh.flags.includes('you_replied'));
  x.sign(fresh);
  const until = x.card(d).body.undoUntil;
  messages.push({ id: 'm5', from: null, at: reply.at + 60_000, text: 'See you tomorrow.' });
  await x.port('voices').look(d.id);
  assert.notDeepEqual(x.card(d).body.notes, fresh.notes);
  assert.equal(x.card(d).body.undoUntil, until);
  await x.tap(d, { action: 'undo', actionId: fresh.actionId });
  await x.wait(UNDO_MS);
  assert.deepEqual(x.service.texts(), []);
});

test('outbound.other_drafts: another writer in the same warning also needs review', async (t) => {
  const x = await outboundStart(t);
  const [d, peer] = [await x.text(), await x.text()];
  const p = await x.prepare(d);
  assert.ok(p.flags.includes('other_draft'));
  // Give the fixture's second writer a distinct name before the next update of the group.
  x.tx((tx) => tx.prepare("UPDATE drafts SET bot = 'another-writer' WHERE id = ?").run([peer.id]));
  await x.prepare(peer);
  const { flags, notes } = x.card(d).body;
  assert.deepEqual(flags, p.flags);
  assert.notDeepEqual(notes, p.notes);
  assert.throws(() => x.sign(p), { code: 'superseded' });
  const fresh = await x.prepare(d);
  assert.deepEqual(fresh.notes, notes);
  x.sign(fresh);
  await x.wait(UNDO_MS);
  assert.deepEqual(x.service.done, [{ key: fresh.actionId, text: fresh.text }]);
});

test('outbound.other_drafts: a repeat in progress can show the new warning on its replacement', async (t) => {
  const x = await outboundStart(t);
  const d = await x.text();
  const first = await x.prepare(d);
  x.channel.during = async (what) => {
    if (what !== 'writers') return;
    x.channel.during = null;
    await x.text();
  };
  const next = await x.prepare(d);
  assert.ok(next.flags.includes('other_draft'));
  assert.throws(() => x.sign(first), { code: 'superseded' });
  assert.deepEqual(x.states(d), ['prepared', 'proposed', 'open']);
  x.sign(next);
  await x.wait(UNDO_MS);
  assert.deepEqual(x.service.done, [{ key: next.actionId, text: next.text }]);
});

test('outbound.other_drafts: a later warning leaves an approved send and its Undo intact', async (t) => {
  const x = await outboundStart(t);
  const d = await x.text();
  const p = await x.prepare(d);
  x.sign(p);
  const until = x.card(d).body.undoUntil;
  const other = await x.text();
  assert.ok(x.card(d).body.flags.includes('other_draft'));
  assert.equal(x.card(d).body.undoUntil, until);
  await x.tap(d, { action: 'undo', actionId: p.actionId });
  assert.deepEqual(x.states(d, p.actionId), ['open', 'superseded', 'open']);
  await x.tap(other, { action: 'discard', rev: other.rev });
  const again = await x.prepare(d);
  x.sign(again);
  await x.text();
  await x.wait(UNDO_MS);
  assert.deepEqual(x.service.done, [{ key: again.actionId, text: again.text }]);
});

test('outbound.repeat: a "Send" whose answer was lost is answered again, and prepares nothing new', async (t) => {
  const x = await outboundStart(t);
  const d = await x.text();
  const first = await x.prepare(d, { op: 'the-tap' });
  const { rev, text, target } = x.card(d).body;
  const again = await x.prepare(d, { op: 'the-tap', rev, text, target });
  assert.deepEqual(again, first);
  assert.equal(x.count('SELECT count(*) AS n FROM actions'), 1);
  // Another tap takes the place of the first, whose signature then sends nothing.
  const next = await x.prepare(d);
  assert.notEqual(next.actionId, first.actionId);
  assert.deepEqual(x.states(d, first.actionId), ['prepared', 'superseded', 'open']);
  assert.throws(() => x.sign(first));
  x.sign(next);
  await x.wait(UNDO_MS);
  assert.deepEqual(
    x.service.done.map((s) => s.key),
    [next.actionId],
  );
});

test('outbound.single_caller: one place in the daemon sends, and it is effect.ts', () => {
  const root = join(import.meta.dirname, '../../src');
  const taken = /import \{[^}]*\bsenderOf\b[^}]*\} from '[^']*\bsenders\.ts'/;
  const using = (what: RegExp): string[] =>
    globSync('**/*.ts', { cwd: root })
      .filter((f) => what.test(readFileSync(join(root, f), 'utf8')))
      .sort();
  assert.deepEqual(using(taken), ['outbound/effect.ts']);
  assert.deepEqual(using(/\bsender\??\.send\(|\.send\(a, key/), ['outbound/effect.ts']);
  // Nor does anybody get hold of the senders as a whole, or of the one that the module of mail shows.
  assert.deepEqual(using(/(?:import \* as [^;]*|export [^;]*|import\()['"][^'"]*\bsenders\.ts['"]/), []);
  assert.deepEqual(
    using(/(?:port|optional)\('mail'\)\??\.sender\b|\{[^}]*\bsender\b[^}]*\} = [^;]*'mail'/),
    [],
  );
  const effect = readFileSync(join(root, 'outbound/effect.ts'), 'utf8');
  assert.equal(effect.match(/\.send\(/g)?.length, 1);
});

test('outbound.held_bytes: a sender gets the bytes that were signed, whatever becomes of the draft', async (t) => {
  const x = await outboundStart(t);
  const d = await x.mail();
  const p = await x.prepare(d);
  x.sign(p);
  // Somebody writes past the parts that look after a draft. The owner has not seen this, so nothing goes.
  const { body } = x.card(d);
  x.tx((tx) => tx.updateCard(d.cardId, { body: { ...body, text: 'Something else entirely.' } }));
  await x.wait(UNDO_MS);
  await rest();
  assert.deepEqual(x.service.texts(), []);
  assert.deepEqual(x.states(d, p.actionId), ['open', 'superseded', 'open']);
  assert.match(x.card(d).body.notSent ?? '', /^It was not sent\. .*has changed since/);
});
