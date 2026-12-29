import assert from 'node:assert/strict';
import { test } from 'node:test';
import { carrierFor } from '../../src/finders/kinds/companies.ts';
import {
  type Kept,
  guessesIn,
  hasArrived,
  isCancelled,
  isReceiptOf,
  keptBy,
  linesFor,
  ownDomain,
} from '../../src/finders/kinds/mail.ts';
import { askedOf } from '../../src/finders/look-mail.ts';
import { nameOf, shownAs } from '../../src/finders/kinds/read.ts';
import type { Candidate, NoticedKind } from '../../src/finders/types.ts';
import { NOW, type Said, readOf } from './support/read.ts';

const DAY = 24 * 60 * 60_000;
/** What it could be about, and of these what needs nobody to judge it. */
const kinds = (s: Said): string[] => guessesIn(readOf(s)).map((g) => g.kind);
const sure = (s: Said): string[] => guessesIn(readOf(s)).flatMap((g) => (g.isSure ? [g.kind] : []));
/** The card, once somebody has said that it is one. */
const card = (kind: NoticedKind, s: Said, line: string | null = null): Candidate =>
  guessesIn(readOf(s))
    .find((g) => g.kind === kind)
    ?.make(line) ?? assert.fail(`no ${kind} in: ${s.text ?? ''}`);

test('finders.promise: what the owner said they would do, with its day, also when the judge is unavailable', () => {
  const said = "I'll send you the plan by Friday.";
  const mail: Said = { sent: true, text: `Thanks for the call. ${said}` };
  const c = card('promise', mail, said);
  assert.deepEqual([c.quote, c.fields.day], [said, '2027-01-22']);
  assert.equal(c.title, "You told Dana Reed (dana@firm.example): I'll send you the plan by Friday.");
  assert.equal(card('promise', mail).quote, said, 'without a sentence code takes the likeliest');
  assert.deepEqual(sure(mail), ['promise']);
  assert.deepEqual(sure({ sent: true, text: 'If they agree I will send the contract.' }), []);
  assert.deepEqual(
    sure({ sent: true, text: 'Please send me the contract.', to: ['one@firm.example', 'two@firm.example'] }),
    [],
  );
  // No day was said: three working days later.
  assert.equal(
    card('promise', { sent: true, text: 'I will call you about the house.' }).fields.day,
    '2027-01-21',
  );
  for (const text of [
    "On 5 Jan 2027, at 10:00, Dana Reed wrote:\nI'll send you the plan by Friday.",
    "Yes.\n-- \nI'll call you back",
  ])
    assert.deepEqual(kinds({ sent: true, text }), [], text);
  const many = ['a', 'b', 'c', 'd'].map((n) => `${n}@firm.example`);
  assert.deepEqual(kinds({ sent: true, to: many, text: said }), []);
});

test('finders.kept: a later mail to that person that brings it, and nothing that only might', () => {
  const promise = (quote: string) => {
    const c = card('promise', { sent: true, text: quote }, quote);
    return { fields: c.fields, quote, accountId: 'acc_1' };
  };
  const plan = promise("I'll send you the plan by Friday.");
  const later = (more: Said): Kept =>
    keptBy(readOf({ sent: true, at: NOW + DAY, thread: 't-9', ...more }), plan);
  assert.equal(later({ text: 'As promised, see the file.', files: ['house plan.pdf'] }), 'yes');
  assert.equal(later({ text: 'Here is the plan.\nhttps://files.example/a' }), 'yes');
  assert.equal(later({ text: 'I sent the plan by post this morning.' }), 'yes');
  // It names nothing of what was said, or only speaks of it, so somebody has to judge it.
  assert.equal(later({ thread: 't-1', text: 'Here you go.', files: ['scan.pdf'] }), 'perhaps');
  assert.equal(later({ text: 'I have a question about the plan.' }), 'perhaps');
  assert.equal(later({ text: 'Lovely to see you on Sunday, thank you.' }), 'perhaps');
  assert.equal(later({ text: 'Sorry, the plan will take until Monday.' }), 'perhaps');
  assert.equal(
    later({ text: 'The plan is still with the architect.', files: ['permit.pdf'] }),
    'perhaps',
    'another file',
  );
  assert.equal(later({ text: 'Here is the plan.', to: ['Lee <lee@else.example>'] }), 'no', 'somebody else');
  assert.equal(later({ text: 'Here is the plan.', at: NOW - DAY }), 'no', 'before it was said');
  assert.equal(later({ sent: false, text: 'Here is the plan.' }), 'no', 'a mail of theirs');
});

test('finders.masked_files: only masked names of separate files go to the judge', () => {
  const r = readOf({ files: ['original.pdf'], pictures: ['logo.png'] });
  r.m.attachments = r.m.attachments.map((a) => ({ ...a, name: 'masked.pdf' }));
  assert.deepEqual(askedOf(r, []).files, ['masked.pdf']);
});

test('finders.kept_signature: the picture and the links of a signature bring nothing', () => {
  const said = "I'll send you the plan by Friday.";
  const signed = 'Sam Lee\nhttps://plan.example/\nhttps://social.example/in/plan-sam';
  const c = card('promise', { sent: true, text: `${said}\n${signed}` }, said);
  const promise = { fields: c.fields, quote: said, accountId: 'acc_1' };
  const later = (more: Said): Kept =>
    keptBy(readOf({ sent: true, at: NOW + DAY, subject: 'Re: The plan', ...more }), promise);
  const text = `Thursday at ten works for me.\n${signed}`;
  assert.equal(later({ text }), 'perhaps');
  assert.equal(later({ text, pictures: ['plan-logo.png'] }), 'perhaps');
  assert.equal(later({ text, files: ['image001.png'] }), 'perhaps', 'a picture that says nothing of itself');
  assert.equal(later({ text: `Have a look.\nhttps://files.example/plan-2.pdf\n${signed}` }), 'yes');
  assert.equal(later({ text: `Here is the plan.\n${signed}`, pictures: ['logo.png'] }), 'yes');
});

test('finders.people: a question that waits, on either side, and only one of somebody known is sure', () => {
  const mine = card('no_answer', { sent: true, text: 'Could we meet on Thursday?' });
  // Asked on Monday, so nobody is reminded of it before Thursday.
  assert.equal(new Date(mine.showsAt).toISOString().slice(0, 10), '2027-01-21');
  const asks: Said = { text: 'Hello Sam. Can you look at the second page?', known: true };
  assert.deepEqual(sure(asks), ['waits_for_you']);
  const theirs = card('waits_for_you', asks);
  assert.equal(
    theirs.title,
    'Dana Reed (dana@firm.example) waits for your answer: Can you look at the second page?',
  );
  assert.equal(theirs.fields.isStranger, undefined);
  const stranger = { ...asks, known: false };
  assert.deepEqual([sure(stranger), card('waits_for_you', stranger).fields.isStranger], [[], true]);
  assert.equal(card('waits_for_you', { ...asks, proof: 'none' }).fields.isStranger, true);
  assert.deepEqual(kinds({ ...asks, proof: 'fail' }), [], 'it is not from whom it says');
  assert.deepEqual(kinds({ ...asks, automatic: true }), [], 'a program');
  for (const text of ['Did you see it? No need to reply.', 'How are you? It has been a while.'])
    assert.deepEqual(sure({ text, known: true }), [], text);
  // The same mail in two mailboxes of the owner is one question.
  const other = card('waits_for_you', { ...asks, account: 'acc_2', thread: 't-7' });
  assert.equal(other.key, theirs.key);
});

test('finders.whose: beside a name that anybody can choose stands what nobody can', () => {
  const p = (name: string | null, handle: string) => ({ name, handle });
  assert.equal(shownAs(p('Dana Reed', 'dana@firm.example')), 'Dana Reed (dana@firm.example)');
  assert.equal(shownAs(p(null, 'dana@firm.example')), 'dana@firm.example');
  // One who calls themselves an address or a site is shown by their own.
  for (const name of ['billing@power.example', 'power.example', 'Northern Power (power.example)'])
    assert.equal(shownAs(p(name, 'x@else.example')), 'x@else.example', name);
  assert.equal(nameOf(p('Dana\u202e\n  Reed', 'dana@firm.example')), 'Dana Reed');
  const long = `${'a'.repeat(60)}@else.example`;
  assert.ok(shownAs(p('Dana Reed', long)).endsWith('@else.example)'), 'the end says whose it is');
  assert.ok(shownAs(p('D'.repeat(200), long)).length < 70);
});

const BILL = 'Your bill is ready.\nInvoice no. INV-20931\nAmount due: €49.00\nPlease pay by 5 February 2027.';
const from = 'Northern Power <billing@power.example>';
const billing: Said = { from, subject: 'Your bill', before: true, automatic: true };
test('finders.bill: sure with a number, one day and one amount, from a proven sender who has written before', () => {
  const whole = { ...billing, text: BILL };
  assert.ok(sure(whole).includes('bill'));
  const c = card('bill', whole);
  assert.equal(c.title, 'Pay €49.00 to Northern Power (power.example) by Friday 5 February');
  assert.deepEqual(
    [c.fields.reference, c.fields.amount?.minor, c.fields.day],
    ['INV-20931', 4900, '2027-02-05'],
  );
  assert.equal(c.from[0]?.url, 'https://mail.example/m-1');
  assert.ok(!sure({ ...whole, before: false }).includes('bill'), 'the first mail ever from there');
  for (const proof of ['none', 'fail'] as const)
    assert.deepEqual(kinds({ ...whole, proof }), [], `nobody proves who sent it: ${proof}`);
  assert.deepEqual([ownDomain('mail.power.example'), ownDomain('gmail.com')], ['power.example', null]);
  for (const text of [
    BILL.replace('5 February', '5 February or 9 February'),
    BILL.replace('€49.00', '€49.00 or €59.00'),
    BILL.replace('5 February 2027', '02/03/2027'),
    BILL.replace('Invoice no. INV-20931\n', ''),
    BILL.replace('5 February 2027', '5 January 2027'),
    'Amount due: €49.00',
  ])
    assert.ok(!sure({ ...billing, text }).includes('bill'), text);
  for (const text of [`${BILL}\nThe amount will be charged automatically.`, `${BILL}\nIt has been paid.`])
    assert.ok(!kinds({ ...billing, text }).includes('bill'), text);
  // Of a day that nobody can read none is said.
  const unclear = card('bill', { ...billing, text: BILL.replace('5 February 2027', '02/03/2027') });
  assert.deepEqual([unclear.fields.day, unclear.clock], [undefined, undefined]);
  assert.match(unclear.why, /names no day that is clear/);
});

test('finders.bill_monthly: the bill of each month is one of its own, whatever number stands on all of them', () => {
  const bill = (day: string, number: string): Candidate =>
    card('bill', {
      ...billing,
      text: `Your bill is ready.\n${number}\nAmount due: €49.00\nPlease pay by ${day}.`,
    });
  for (const number of ['Account no. 40012345', 'Customer number: 40012345', 'Reference: 40012345', '']) {
    const [first, next] = [bill('5 February 2027', number), bill('5 March 2027', number)];
    assert.notEqual(first.key, next.key, number);
    assert.equal(bill('5 February 2027', number).key, first.key, 'the same bill, sent once more');
  }
  // Whose account it is says nothing of which bill it is.
  assert.equal(bill('5 February 2027', 'Account no. 40012345').fields.reference, undefined);
  assert.equal(bill('5 February 2027', 'Customer number: 40012345').fields.reference, undefined);
});

test('finders.bill_facts: what a sender says for programs counts before their words', () => {
  const facts = {
    ...{ '@type': 'Invoice', confirmationNumber: 'R-77', paymentDueDate: '2027-02-10' },
    totalPaymentDue: { price: '120.50', priceCurrency: 'EUR' },
  };
  const html = (o: object): string =>
    `<p>Your bill</p><script type="application/ld+json">${JSON.stringify(o)}</script>`;
  const said = { ...billing, text: 'Your bill' };
  const c = card('bill', { ...said, html: html(facts) });
  assert.deepEqual([c.fields.day, c.fields.amount?.minor, c.fields.reference], ['2027-02-10', 12050, 'R-77']);
  const paid = html({ ...facts, paymentStatus: 'https://schema.org/PaymentComplete' });
  assert.ok(!kinds({ ...said, html: paid }).includes('bill'));
});

test('finders.close: a receipt closes the bill that it names, and no other one of the same price', () => {
  const bill = card('bill', { ...billing, text: BILL });
  const receipt = (text: string, more: Partial<Said> = {}) =>
    isReceiptOf(readOf({ from, subject: 'Payment received', text, ...more }), bill);
  assert.ok(receipt('Thank you for your payment of €49.00 for invoice INV-20931.'));
  assert.ok(receipt('Thank you for your payment of €49.00.'));
  assert.ok(!receipt('Thank you for your payment of €49.00 for invoice INV-20777.'), 'another bill');
  assert.ok(!receipt('Thank you for your payment of €19.00.'));
  assert.ok(!receipt('Thank you for your payment of €49.00.', { from: 'Else <a@else.example>' }));
  assert.ok(!receipt('Thank you for your payment of €49.00.', { proof: 'fail' }));
});

test('finders.not_english: a text in another language or script gives nothing, ends nothing and breaks nothing', () => {
  const bill = card('bill', { ...billing, text: BILL });
  for (const text of [
    'Kannst du mir bitte den Plan für das neue Haus schicken, wenn du morgen Zeit hast? INV-20931, 49,00 EUR bis 5.2.2027.',
    'Por favor envíame los planos de la casa nueva cuando tengas tiempo, ¿puedes hacerlo antes del 05.02.2027?',
    '请在2027年2月5日之前支付 €49.00。INV-20931 你能来吗？',
    'Можешь прислать план до 05.02.2027? INV-20931 €49.00',
    'هل يمكنك إرسال الخطة قبل 05.02.2027؟ INV-20931',
    '来てくれますか? 1Z999AA10123456784',
    '👩‍👩‍👧 ✅ \u202e?\u0000 \ud83d',
    '',
    "-- \nI'll call you back",
  ])
    for (const more of [{ sent: true }, { known: true, before: true }, billing]) {
      const said = { ...more, subject: '', text };
      assert.deepEqual(kinds(said), [], text);
      assert.ok(!isReceiptOf(readOf(said), bill) && !hasArrived(readOf(said), bill), text);
    }
});

test('finders.renewal_expiry_parcel: the facts of each come from its own words', () => {
  const shop: Said = { from: 'Cloud Box <no-reply@cloud.example>', before: true, automatic: true };
  const plan = card('renewal', { ...shop, text: 'Your plan renews on 1 March 2027 for $99.00 per year.' });
  assert.deepEqual(
    [plan.fields.day, plan.fields.yearly, plan.fields.amount?.minor],
    ['2027-03-01', true, 9900],
  );
  assert.equal(new Date(plan.showsAt).toISOString().slice(0, 10), '2027-02-22');
  assert.ok(isCancelled(readOf({ ...shop, text: 'Your plan has been cancelled.' }), plan));
  const paper = card('expiry', { ...shop, text: 'Your passport expires on 1 September 2027.' });
  assert.deepEqual([paper.fields.day, paper.fields.paper], ['2027-09-01', 'identity']);
  assert.deepEqual(sure({ ...shop, text: 'Your plan renews on 1 March 2027 for $99.00 per year.' }), [
    'renewal',
  ]);
  assert.deepEqual(sure({ ...shop, text: 'Your Cloud Box plan renews on 1 March 2027.' }), ['renewal']);
  assert.deepEqual(sure({ ...shop, text: 'Your passport expires on 1 September 2027.' }), ['expiry']);
  assert.deepEqual(sure({ ...shop, text: 'Your parcel 1Z999AA10123456784 is arriving on Wednesday.' }), [
    'delivery',
  ]);
  for (const text of [
    'Your trial could renew on 1 March 2027 for $99.00 per year.',
    'Your plan renews on 1 March 2027.',
    'Your passport expires on 1 January 2027.',
    'Newsletter. Your membership expires on 1 September 2027.',
    'Your parcel 1Z999AA10123456785 is arriving on Wednesday.',
    'Your parcel 1Z999AA10123456784 has been delivered.',
    'Your plan renews for $99.00. The invoice comes on 1 March 2027.',
    'Your discount code expires on 1 March 2027.',
  ])
    assert.deepEqual(sure({ ...shop, text }), [], text);

  const mail = { from: 'Parcels <track@parcels.example>', automatic: true };
  const parcel = card('delivery', {
    ...mail,
    text: 'Your parcel 1Z999AA10123456784 is arriving on Wednesday.',
  });
  assert.equal(parcel.fields.day, '2027-01-20');
  assert.ok(hasArrived(readOf({ ...mail, text: 'Your parcel 1Z999AA10123456784 was delivered.' }), parcel));
  assert.ok(
    !hasArrived(readOf({ ...mail, text: 'Your parcel 1Z999AA10123456784 could not be delivered.' }), parcel),
  );
});

test('finders.lines: a judge reads few sentences of a mail, the telling ones, and no link', () => {
  const filler = Array.from({ length: 40 }, (_, n) => `Here is what we did on day ${n + 1} of it.`).join(' ');
  const lines = linesFor(
    readOf({ known: true, text: `${filler} See https://a.example/x?y=1 now. Can you sign it by Friday?` }),
  );
  assert.ok(lines.length <= 14, String(lines.length));
  assert.ok(lines.includes('Can you sign it by Friday?'));
  assert.ok(lines.every((l) => !l.includes('://')));
});

test('finders.bind_parcel: a number does not give a different sender the order', () => {
  const text = 'Your parcel 1Z999AA10123456784 is arriving on Wednesday.';
  const shop = card('delivery', { from: 'shop@kites.example', text });
  const other = card('delivery', { from: 'shop@flowers.example', text });
  assert.notEqual(other.key, shop.key);
  const number = shop.fields.number ?? assert.fail('missing tracking number');
  const senders = ['flowers.example', 'fedex.com', 'ups.com', 'usps.com'];
  const carriers = senders.filter((domain) => carrierFor(domain, number));
  assert.deepEqual(carriers, ['ups.com']);
  for (const domain of senders) {
    const mail = readOf({ from: `fixture@${domain}`, text: `Your parcel ${number} was delivered.` });
    assert.equal(hasArrived(mail, shop), carriers.includes(domain), domain);
  }
});
test('finders.one_sent: copies of one owner message have the same identity across providers', () => {
  for (const [kind, text] of [
    ['promise', 'I will send you the folders on Friday.'],
    ['no_answer', 'Can you send the folders on Friday?'],
  ] as const) {
    const key = (account: string, at = NOW) =>
      card(kind, { text, sent: true, thread: account, account, at }).key;
    const copy = (account: string, at: number, internetId: string) =>
      card(kind, { text, sent: true, thread: account, account, at, internetId }).key;
    assert.equal(copy('one', NOW, 'one@home.example'), copy('two', NOW + 42000, 'one@home.example'));
    assert.notEqual(copy('one', NOW, 'one@home.example'), copy('two', NOW, 'another@home.example'));
    assert.equal(key('one'), key('two'));
    assert.notEqual(key('one'), key('one', NOW + DAY));
  }
});
