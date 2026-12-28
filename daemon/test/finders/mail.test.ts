import assert from 'node:assert/strict';
import { test } from 'node:test';
import { foundIn, hasArrived, isCancelled, isReceiptOf, ownDomain } from '../../src/finders/kinds/mail.ts';
import type { Candidate } from '../../src/finders/types.ts';
import { type Said, readOf } from './support/read.ts';

const kinds = (s: Said): string[] => foundIn(readOf(s)).map((c) => c.kind);
const one = (s: Said): Candidate => {
  const all = foundIn(readOf(s));
  assert.equal(
    all.length,
    1,
    all.map((c) => `${c.kind}: ${c.title}`).join('\n') || `nothing in: ${s.text ?? ''}`,
  );
  return all[0] ?? assert.fail();
};

test('finders.promise: what the owner said they would do, and nothing that is an "if" or a question', () => {
  const c = one({ sent: true, text: "Thanks for the call. I'll send you the plan by Friday." });
  assert.equal(c.kind, 'promise');
  assert.equal(c.quote, "I'll send you the plan by Friday.");
  assert.equal(c.fields.day, '2027-01-22');
  assert.equal(c.title, "You told Dana Reed: I'll send you the plan by Friday.");
  // No day was said: three working days later.
  assert.equal(one({ sent: true, text: 'I will call you about the house.' }).fields.day, '2027-01-21');
  for (const text of [
    "If it rains I'll send you the other plan.",
    "I'll probably send it on Friday.",
    "I won't send it.",
    'I will be in the office on Friday.',
    "On 5 Jan 2027, at 10:00, Dana Reed wrote:\nI'll send you the plan by Friday.",
    "Yes.\n-- \nI'll call you back",
  ])
    assert.deepEqual(kinds({ sent: true, text }), [], text);
  const many = ['a', 'b', 'c', 'd'].map((n) => `${n}@firm.example`);
  assert.deepEqual(kinds({ sent: true, to: many, text: "I'll send you the plan by Friday." }), []);
});

test('finders.people: a question that waits, on either side, and only from somebody the owner writes to', () => {
  const mine = one({ sent: true, text: 'Could we meet on Thursday?' });
  assert.equal(mine.kind, 'no_answer');
  // Asked on Monday, so nobody is reminded of it before Thursday.
  assert.equal(new Date(mine.showsAt).toISOString().slice(0, 10), '2027-01-21');
  const theirs = one({ text: 'Hello Sam. Can you look at the second page?', known: true });
  assert.equal(theirs.kind, 'waits_for_you');
  assert.equal(theirs.title, 'Dana Reed waits for your answer: Can you look at the second page?');
  assert.deepEqual(kinds({ text: 'Can you look at the second page?' }), [], 'a stranger');
  assert.deepEqual(kinds({ text: 'Can you look at it?', known: true, automatic: true }), [], 'a program');
  assert.deepEqual(kinds({ text: 'Did you see it? No need to reply.', known: true }), []);
  assert.deepEqual(kinds({ text: 'Fine. See you there.', known: true }), []);
});

const BILL = 'Your bill is ready.\nInvoice no. INV-20931\nAmount due: €49.00\nPlease pay by 5 February 2027.';
const from = 'Northern Power <billing@power.example>';
test('finders.bill: one day, one amount, from a proven sender who has written before', () => {
  const c = one({ from, subject: 'Your bill', text: BILL, before: true, automatic: true });
  assert.equal(c.kind, 'bill');
  assert.equal(c.title, 'Pay €49.00 to Northern Power by Friday 5 February');
  assert.deepEqual(
    [c.fields.reference, c.fields.amount?.minor, c.fields.day],
    ['INV-20931', 4900, '2027-02-05'],
  );
  const base = { from, subject: 'Your bill', automatic: true };
  assert.deepEqual(kinds({ ...base, text: BILL }), [], 'the first mail ever from there');
  assert.deepEqual(
    kinds({ ...base, text: BILL, before: true, proof: 'none' }),
    [],
    'nobody proves who sent it',
  );
  assert.deepEqual([ownDomain('mail.power.example'), ownDomain('gmail.com')], ['power.example', null]);
  for (const text of [
    `${BILL}\nThe amount will be charged automatically.`,
    BILL.replace('5 February', '5 February or 9 February'),
    BILL.replace('€49.00', '€49.00 or €59.00'),
    BILL.replace('5 February 2027', '02/03/2027'),
    'Amount due: €49.00',
    BILL.replace('5 February 2027', '5 January 2027'),
  ])
    assert.deepEqual(kinds({ ...base, before: true, text }), [], text);
});

test('finders.bill_monthly: the bill of each month is one of its own, whatever number stands on all of them', () => {
  const bill = (day: string, number: string): Candidate =>
    one({
      ...{ from, subject: 'Your bill', before: true, automatic: true },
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
  const c = one({ from, before: true, automatic: true, text: 'Your bill', html: html(facts) });
  assert.deepEqual(
    [c.kind, c.fields.day, c.fields.amount?.minor, c.fields.reference],
    ['bill', '2027-02-10', 12050, 'R-77'],
  );
  const paid = html({ ...facts, paymentStatus: 'https://schema.org/PaymentComplete' });
  assert.deepEqual(kinds({ from, before: true, automatic: true, text: 'Your bill', html: paid }), []);
});

test('finders.close: a receipt closes the bill that it names, and no other one of the same price', () => {
  const bill = one({ from, subject: 'Your bill', text: BILL, before: true });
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
  const bill = one({ from, subject: 'Your bill', text: BILL, before: true });
  for (const text of [
    'Kannst du mir bitte den Plan für das neue Haus schicken, wenn du morgen Zeit hast? INV-20931, 49,00 EUR bis 5.2.2027.',
    'Por favor envíame los planos de la casa nueva cuando tengas tiempo, ¿puedes hacerlo antes del 05.02.2027?',
    '请在2027年2月5日之前支付 €49.00。INV-20931 你能来吗？',
    'Можешь прислать план до 05.02.2027? INV-20931 €49.00',
    'هل يمكنك إرسال الخطة قبل 05.02.2027؟ INV-20931',
    '来てくれますか? 1Z999AA10123456784',
    '👩‍👩‍👧 ✅ \u202e?\u0000 \ud83d',
    '',
  ])
    for (const more of [
      { sent: true },
      { known: true, before: true },
      { from, before: true, automatic: true },
    ]) {
      const said = { ...more, subject: '', text };
      assert.deepEqual(kinds(said), [], text);
      assert.ok(!isReceiptOf(readOf(said), bill) && !hasArrived(readOf(said), bill), text);
    }
});

test('finders.renewal_expiry_parcel: each by its own words, and what is an offer is none of them', () => {
  const shop = { from: 'Cloud Box <no-reply@cloud.example>', before: true, automatic: true };
  const plan = one({ ...shop, text: 'Your plan renews on 1 March 2027 for $99.00 per year.' });
  assert.deepEqual([plan.kind, plan.fields.day, plan.fields.yearly], ['renewal', '2027-03-01', true]);
  assert.equal(new Date(plan.showsAt).toISOString().slice(0, 10), '2027-02-22');
  assert.ok(isCancelled(readOf({ ...shop, text: 'Your plan has been cancelled.' }), plan));
  const paper = one({ ...shop, text: 'Your passport expires on 1 September 2027.' });
  assert.deepEqual([paper.kind, paper.fields.paper], ['expiry', 'identity']);
  for (const text of [
    'Your discount code expires on 1 March 2027.',
    'Your plan has been renewed on 1 March 2027.',
  ])
    assert.deepEqual(kinds({ ...shop, text }), [], text);

  const mail = { from: 'Parcels <track@parcels.example>', automatic: true };
  const parcel = one({ ...mail, text: 'Your parcel 1Z999AA10123456784 is arriving on Wednesday.' });
  assert.deepEqual([parcel.kind, parcel.fields.day], ['delivery', '2027-01-20']);
  assert.ok(hasArrived(readOf({ ...mail, text: 'Your parcel 1Z999AA10123456784 was delivered.' }), parcel));
  assert.ok(
    !hasArrived(readOf({ ...mail, text: 'Your parcel 1Z999AA10123456784 could not be delivered.' }), parcel),
  );
  assert.deepEqual(
    kinds({ ...mail, text: 'Your parcel 1Z999AA10123456785 is arriving on Wednesday.' }),
    [],
    'a wrong digit',
  );
});
