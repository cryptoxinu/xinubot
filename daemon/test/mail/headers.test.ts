import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateSendTarget } from '@xinu/proto/validators';
import { fileNameAsSent } from '../../src/connectors/mail/as-sent.ts';
import {
  type HeaderLine,
  decodedAs,
  disprovedIn,
  fileNameOf,
  givenName,
  givenSubject,
  isAutomatic,
  isNobody,
  linkedBy,
  nameOf,
  peopleIn,
  provedBy,
  saidByGoogle,
  saidByMicrosoft,
  subjectOf,
} from '../../src/connectors/mail/headers.ts';
import { answersIn, linksIn } from '../../src/connectors/mail/links.ts';
import type { Named } from '../../src/connectors/mail/types.ts';
import { proofLines } from '../support/fake-mail/index.ts';

/** Google's own domain for groups, which mail there has. */
const GROUP = ['team', 'googlegroups.com'].join('@');
const people = (line: string): [string, string | null][] =>
  peopleIn(line).map((p) => [p.handle.value, p.name]);
const from = (address: string): Named => peopleIn(address)[0] ?? assert.fail(address);
const lines = (all: Record<string, string | string[]>): HeaderLine[] =>
  Object.entries(all).flatMap(([name, v]) => [v].flat().map((value) => ({ name, value })));

test('headers.people: who a line names, by its marks and not by what a name looks like', () => {
  assert.deepEqual(people('Dana Reed <dana@firm.example>, kim@other.example'), [
    ['dana@firm.example', 'Dana Reed'],
    ['kim@other.example', null],
  ]);
  // The old and the odd ways to write one.
  assert.deepEqual(people('"Reed, Dana" <dana@firm.example>'), [['dana@firm.example', 'Reed, Dana']]);
  assert.deepEqual(people('dana@firm.example (Dana (at work))'), [['dana@firm.example', null]]);
  assert.deepEqual(people('Team: ann@firm.example, ben@firm.example;, cy@firm.example'), [
    ['ann@firm.example', null],
    ['ben@firm.example', null],
    ['cy@firm.example', null],
  ]);
  assert.deepEqual(people('<@relay.example:dana@firm.example>'), [['dana@firm.example', null]]);
  assert.deepEqual(people('undisclosed-recipients:;'), []);
  // An address in a name is a name.
  for (const line of [
    '"boss@work.example" <stranger@else.example>',
    '=?utf-8?B?Ym9zc0B3b3JrLmV4YW1wbGUgPGJvc3NAd29yay5leGFtcGxlPiw=?= <stranger@else.example>',
    '(boss@work.example) stranger@else.example',
    '"\\"<boss@work.example>\\"" <stranger@else.example>',
    '"boss@work.example, " <stranger@else.example>',
  ])
    assert.deepEqual(
      people(line).map(([address]) => address),
      ['stranger@else.example'],
      line,
    );
  assert.deepEqual(people('"boss@work.example"'), []);
  // One that is not closed, and one of a hundred thousand.
  assert.deepEqual(people('Dana <dana@firm.example'), []);
  const start = performance.now();
  assert.equal(peopleIn('a@b.example,'.repeat(100_000)).length, 500);
  peopleIn('('.repeat(200_000));
  peopleIn('"'.repeat(200_001));
  peopleIn('<'.repeat(200_000));
  assert.ok(performance.now() - start < 2000);
});

test('headers.words: names and subjects in other letters, and nothing in them that nobody sees', () => {
  assert.equal(subjectOf('=?utf-8?Q?Gr=C3=BC=C3=9Fe?= aus =?iso-8859-1?q?K=F6ln?='), 'Grüße aus Köln');
  // A letter that is cut between two words.
  assert.equal(subjectOf('=?utf-8?B?R3LD?=\r\n =?utf-8?B?vMOfZQ==?='), 'Grüße');
  assert.equal(
    subjectOf('=?ISO-2022-JP?B?GyRCNDsbKEI=?='),
    new TextDecoder('iso-2022-jp').decode(Buffer.from('GyRCNDsbKEI=', 'base64')),
  );
  assert.equal(subjectOf('=?no-such-thing?B?SGk=?='), 'Hi');
  assert.equal(subjectOf('100% =?=?='), '100% =?=?=');
  assert.equal(nameOf('Da\u200bna\u202e \r\n Reed'), 'Dana Reed');
  assert.equal(nameOf(' \u200b '), null);
  assert.equal(subjectOf('x'.repeat(5000)).length, 2000);
  // As it was typed, and one that was folded on its way has no space more.
  assert.equal(subjectOf('The  key,   again'), 'The  key,   again');
  assert.equal(subjectOf('The\r\n key'), 'The key');
  assert.equal(decodedAs(Buffer.from('caf\xe9', 'latin1'), 'utf-7'), 'café');
});

test('headers.given: what a service has read already is not read a second time', () => {
  const typed = '=?UTF-8?B?SGk=?=';
  assert.deepEqual([givenSubject(typed), givenName(typed)], [typed, typed]);
  assert.deepEqual([subjectOf(typed), nameOf(typed)], ['Hi', 'Hi']);
  assert.deepEqual([givenSubject('The\r\n key '), givenName(' \u200b ')], ['The key', null]);
});

test('headers.file_name: what a file is stands at the end of its name, and nothing pushes that out of sight', () => {
  for (const blank of [' ', '\u00a0', '\u2003', '\u3000', '\u2800', '\u3164', '\u115f', ' \u00a0\u2003'])
    assert.equal(fileNameOf(`invoice.pdf${blank.repeat(200)}.exe`), 'invoice.pdf .exe', escape(blank));
  // Blanks of an ordinary name stay as they are.
  assert.equal(fileNameOf('The plan   of May.pdf'), 'The plan   of May.pdf');
  const long = fileNameOf(`${'plan '.repeat(100)}.pdf.exe`);
  assert.ok(long.length <= 255 && long.endsWith('.exe'), long);
  assert.deepEqual([fileNameOf(''), fileNameOf('  ')], ['', '']);
});

test('headers.file_name: one rule for what comes in and what goes out, within what the contract lets through', () => {
  const withFile = (name: string): unknown => ({
    ...{ channel: 'mail', account: 'acc_1', to: ['dana@firm.example'], cc: [], bcc: [], subject: 'The key' },
    attachments: [{ name, sha256: 'a'.repeat(64), size: 1 }],
  });
  for (const given of [
    'The plan   of May.pdf',
    `invoice.pdf${' '.repeat(200)}.exe`,
    `${'\u{20000}'.repeat(130)}.pdf`,
    `a${'\u{20000}'.repeat(130)}`,
    `${'👩‍🚀'.repeat(80)}.pdf`,
    `${'plan '.repeat(60)}.${'e'.repeat(60)}`,
    `${'plan '.repeat(60)}.${'\u{20000}'.repeat(140)}`,
    `one/two\\three.txt`,
    `${'a'.repeat(300)}`,
  ]) {
    const [incoming, outgoing] = [fileNameOf(given), fileNameAsSent(given)];
    assert.equal(incoming, outgoing, given);
    // What was approved is never changed after that, so the rule changes nothing of what it gave.
    assert.equal(fileNameAsSent(outgoing), outgoing, given);
    assert.ok(outgoing.length <= 255 && outgoing.isWellFormed(), `${outgoing.length}`);
    assert.ok(validateSendTarget(withFile(outgoing)), given);
  }
  assert.equal(fileNameAsSent(`invoice.pdf${' '.repeat(200)}.exe`), 'invoice.pdf .exe');
  assert.match(fileNameAsSent(`${'plan '.repeat(60)}.${'e'.repeat(60)}`), /\.e{60}$/);
  assert.equal(fileNameOf('one/two\\three.txt'), 'one_two_three.txt');
});

test('headers.proof: only what the receiving server found itself, and of the very domain in From', () => {
  const dana = from('Dana <dana@firm.example>');
  const said = (...results: string[]): string =>
    provedBy(
      lines({ From: 'Dana <dana@firm.example>', 'Authentication-Results': results }),
      dana,
      saidByGoogle,
    );
  const ok =
    'mx.google.com; spf=pass smtp.mailfrom=x@firm.example; dmarc=pass (p=NONE) header.from=firm.example';
  assert.equal(said(ok), 'pass');
  assert.equal(said('mx.google.com; dkim=pass header.d=firm.example header.s=a'), 'pass');
  assert.equal(said('mx.google.com; dkim=pass header.i=@firm.example'), 'pass');
  for (const [line, want] of [
    // Another domain was proved, or none.
    ['mx.google.com; dmarc=pass header.from=else.example', 'fail'],
    ['mx.google.com; dkim=pass header.d=else.example', 'none'],
    ['mx.google.com; dkim=pass header.d=example', 'none'],
    ['mx.google.com; dkim=pass header.d=irm.example', 'none'],
    ['mx.google.com; spf=pass smtp.mailfrom=firm.example', 'none'],
    ['mx.google.com; dmarc=fail header.from=firm.example; dkim=pass header.d=firm.example', 'fail'],
    // Written by the sender into what the server repeats.
    ['mx.google.com; spf=pass (dmarc=pass header.from=firm.example) smtp.mailfrom=x.example', 'none'],
    ['mx.google.com; spf=pass smtp.mailfrom="a; dmarc=pass header.from=firm.example"@x.example', 'none'],
    ['mx.google.com; dmarc=pass header.from=firm.example; dmarc=fail header.from=x.example', 'fail'],
    // A server that is not the one that took it in.
    ['mx.else.example; dmarc=pass header.from=firm.example', 'none'],
    ['mx.google.com.else.example; dmarc=pass header.from=firm.example', 'none'],
  ] as const)
    assert.equal(said(line), want, line);
  // What stands below came in with the mail.
  assert.equal(said('mx.google.com; dmarc=fail header.from=firm.example', ok), 'fail');
  assert.equal(said('mx.google.com; spf=none', ok), 'none');
  assert.equal(said(), 'none');
  assert.equal(
    provedBy(
      lines({ From: ['a@x.example', 'b@y.example'], 'Authentication-Results': ok }),
      dana,
      saidByGoogle,
    ),
    'fail',
  );
  assert.equal(provedBy([], null, saidByGoogle), 'fail');
});

test('headers.disproved: of a server that nobody knows only a failed check is believed, and without one nothing is said', () => {
  const dana = from('Dana <dana@firm.example>');
  const said = (...results: string[]): string =>
    disprovedIn(lines({ From: 'Dana <dana@firm.example>', 'Authentication-Results': results }), dana);
  assert.equal(said(), 'none');
  assert.equal(said('mx.else.example; spf=pass; dmarc=fail header.from=firm.example'), 'fail');
  assert.equal(said('mx.else.example; dmarc=fail (p=none)'), 'fail');
  // Whoever writes a mail can write that it passed.
  assert.equal(
    said('mx.else.example; dkim=pass header.d=firm.example; dmarc=pass header.from=firm.example'),
    'none',
  );
  assert.equal(said('mx.else.example; dmarc=fail header.from=else.example'), 'none');
  assert.equal(
    said('mx.else.example; spf=none', 'mx.old.example; dmarc=fail header.from=firm.example'),
    'none',
  );
  assert.equal(disprovedIn(lines({ From: ['a@x.example', 'b@y.example'] }), dana), 'fail');
  assert.equal(disprovedIn([], null), 'none');
});

test('headers.proof: at Microsoft, whose line has no name, it is the one above the server that took the mail in', () => {
  const dana = from('Dana <dana@firm.example>');
  const line = (name: string, value: string): HeaderLine => ({ name, value });
  const [hop, result, door] = proofLines('microsoft', 'firm.example').map((l) => line(...l));
  assert.ok(hop !== undefined && result !== undefined && door !== undefined);
  const said = (...all: HeaderLine[]): string =>
    provedBy([...all, line('From', 'Dana <dana@firm.example>')], dana, saidByMicrosoft);
  assert.equal(said(hop, result, door), 'pass');
  assert.equal(
    said(hop, line('Authentication-Results', 'spf=fail; dkim=none; dmarc=fail'), door, result),
    'fail',
  );
  // The same line, written by the sender, stands below that server.
  assert.equal(said(hop, door, result), 'none');
  assert.equal(said(result), 'pass');
  for (const by of ['mx.else.example', 'outlook.com.else.example', 'DB5.mail.protection.outlook.com'])
    assert.equal(
      said(line('Received', `from a.prod.outlook.com (192.0.2.7) by ${by} with ESMTP`), result),
      'none',
      by,
    );
  // What the other side calls itself, and a word in a comment, are no server of Microsoft.
  for (const received of [
    'from by (192.0.2.7) by mx.else.example with ESMTP',
    'from x (by a.prod.outlook.com) by mx.else.example with ESMTP',
    'something that nobody can read',
  ])
    assert.equal(said(line('Received', received), result), 'none', received);
  assert.equal(said(), 'none');
});

test('headers.automatic: what a program or a list has sent is known for it', () => {
  const dana = from('dana@firm.example');
  for (const h of [
    { 'Auto-Submitted': 'auto-replied' },
    { Precedence: 'bulk' },
    { 'List-Id': '<news.firm.example>' },
    { 'List-Unsubscribe': '<https://firm.example/u>' },
    { 'X-Autoreply': 'yes' },
  ])
    assert.equal(isAutomatic(lines(h), dana), true, JSON.stringify(h));
  assert.equal(isAutomatic(lines({ 'Auto-Submitted': 'no', Precedence: 'first-class' }), dana), false);
  for (const address of [
    ...['no-reply@shop.example', 'noreply+12@shop.example', 'MAILER-DAEMON@firm.example'],
    ...[GROUP, 'dev@lists.firm.example', 'x@reply.git.example'],
  ])
    assert.equal(isNobody(from(address)), true, address);
  for (const address of ['nora@firm.example', 'replyall@firm.example', 'bouncer@club.example'])
    assert.equal(isNobody(from(address)), false, address);
});

test('mail.answer_ids: an id in other letters than plain ones is none, wherever a mail has it', () => {
  // The low byte of each of these is a sign that ends a line.
  const sly = 'a\u010d\u010aBcc:spy@evil.example';
  const of = (id: string, references: string, inReplyTo = '') =>
    linkedBy(lines({ 'message-id': id, references, 'in-reply-to': inReplyTo }));
  assert.deepEqual(of('<a.1+b@x.example>', '<1@x.example> <2@x.example>'), {
    ...{ id: 'a.1+b@x.example', references: ['1@x.example', '2@x.example'] },
  });
  assert.deepEqual(of(`<${sly}>`, `<1@x.example> <${sly}> <gr\u00fcn@x.example>`), {
    ...{ id: null, references: ['1@x.example'] },
  });
  assert.deepEqual(of('<a b@x.example>', '', `<${sly}>`), { id: null, references: [] });
});

test('mail.answers: where a mail wants its answers is found whatever its sender has written around it', () => {
  const of = (facts: unknown, more = ''): string[] =>
    answersIn({
      ...{ tool: 'mail', operation: 'thread', args: {} },
      result: { content: [{ type: 'text', text: JSON.stringify(facts) + more }], origin: 'untrusted' },
    } as unknown as Parameters<typeof answersIn>[0]);
  const [one, two] = ['one@post.example', 'two@xn--bcher-kva.example'];
  assert.deepEqual(of({ mails: [{ replyTo: 'whatever', answersTo: [one, two] }, {}] }), [one, two]);
  // The whole of a long result, in which the texts follow on lines of their own.
  assert.deepEqual(of({ mail: { answersTo: [one] } }, `\n{"mail":{"answersTo":["${two}"]}}`), [one]);
  // A result of before that list: a name that opens a bracket or a quote and never ends it hides nothing.
  for (const name of ['', 'Dana ( ', '"Dana ', 'Dana (x) , '])
    assert.deepEqual(of({ mail: { replyTo: `${name}<${one}>, ${two} (bücher.example)` } }), [one, two], name);
  assert.deepEqual([of({ mail: {} }), of([1]), of('no facts')], [[], [], []]);
  // The whole of a long result was purged. Of its two ends the facts can be cut anywhere, and then every address counts.
  const cut = (...texts: string[]): string[] =>
    answersIn({
      ...{ tool: 'mail', operation: 'thread', args: {}, isCut: true },
      result: { content: texts.map((text) => ({ type: 'text', text })), origin: 'untrusted' },
    } as unknown as Parameters<typeof answersIn>[0]);
  assert.deepEqual(cut(`{"mails":[{"answersTo":["${one}"],"sub`, `ject":"x"}] ${two}`), [one, two]);
  // One that is whole up to the end of its first line is read as ever.
  assert.deepEqual(cut(`${JSON.stringify({ mail: { answersTo: [one] } })}\nWrite to ${two}`), [one]);
});

test('mail.links: an address in a mail counts as told by that mail, and by nobody else', () => {
  const of = (facts: unknown, ...blocks: string[]) =>
    linksIn({
      ...{ tool: 'mail', operation: 'thread', args: {} },
      result: {
        content: [JSON.stringify(facts), ...blocks].map((text) => ({ type: 'text', text })),
        origin: 'untrusted',
      },
    } as unknown as Parameters<typeof linksIn>[0]);
  const one = { ref: { messageId: 'm-1' }, subject: 'See https://a.example/s', textBlock: 1, quotedBlock: 2 };
  const two = { ref: { messageId: 'm-2' }, subject: '', textBlock: 3 };
  const got = of(
    { mails: [one, two] },
    'Open https://b.example/one now',
    'It said https://c.example/two',
    'https://d.example/three',
  );
  assert.deepEqual(got, [
    { url: 'https://a.example/s', from: 'mail:m-1' },
    { url: 'https://b.example/one', from: 'mail:m-1' },
    { url: 'https://c.example/two', from: 'mail:m-1' },
    { url: 'https://d.example/three', from: 'mail:m-2' },
  ]);
  assert.deepEqual(of({ mail: { ...one, quotedBlock: undefined } }, 'nothing').length, 1);
  // A mail that cannot be told from another gives none, and a text that no mail names neither.
  assert.deepEqual(of({ mails: [{ ref: { messageId: 'a b' }, textBlock: 1 }] }, 'https://b.example/one'), []);
  assert.deepEqual(of({ mails: [] }, 'https://b.example/one'), []);
  assert.deepEqual(of([1], 'https://b.example/one'), []);
});
