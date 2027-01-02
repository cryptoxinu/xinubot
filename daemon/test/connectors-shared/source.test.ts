import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DigestCard, DigestItem } from '@xinu/proto';
import { type Handle, parseHandle } from '../../src/connectors/shared/handles.ts';
import {
  type FilterField,
  type MessageFacts,
  type MessageFilter,
  checkDigest,
  eventOf,
  filterOf,
  matches,
} from '../../src/connectors/shared/message-source.ts';

const at = (s: string): Handle => parseHandle('email', s) ?? assert.fail(s);
const FACTS: MessageFacts = {
  ...{ from: at('Dana@Mail.Firm.example'), to: [at('sam@home.example'), at('kim@other.example')] },
  ...{ subject: 'The Offer of May', text: 'Ten percent, and not more.', labels: ['Work', 'INBOX'] },
  ...{ hasAttachment: true, knownSender: true, direct: true, mentionsOwner: false, authenticated: true },
  audience: 'investors',
};
const one = (field: FilterField, op: 'contains' | 'equals', value: string): MessageFilter => [
  { field, op, value },
];

test('filter.table', () => {
  const table: [boolean, MessageFilter][] = [
    [true, one('from', 'equals', 'dana@mail.firm.example')],
    [true, one('from', 'contains', 'DANA@')],
    [false, one('from', 'equals', 'dana')],
    [true, one('from_domain', 'equals', 'mail.firm.example')],
    [true, one('from_domain', 'equals', 'Firm.example')],
    // The end of a name is not the name.
    [false, one('from_domain', 'equals', 'irm.example')],
    [false, one('from_domain', 'equals', 'example.com')],
    [true, one('to', 'equals', 'kim@other.example')],
    [false, one('to', 'equals', 'dana@mail.firm.example')],
    [true, one('subject', 'contains', 'offer')],
    [false, one('subject', 'equals', 'offer')],
    [true, one('text', 'contains', 'TEN percent')],
    [true, one('label', 'equals', 'work')],
    [false, one('label', 'equals', 'wor')],
    [false, one('channel', 'equals', 'C1')],
    [true, one('audience', 'equals', 'investors')],
    [true, one('has_attachment', 'equals', 'true')],
    [false, one('has_attachment', 'equals', 'false')],
    [true, one('direct', 'equals', 'true')],
    [true, one('mentions_owner', 'equals', 'false')],
    [true, one('known_sender', 'equals', 'true')],
    [true, one('authenticated', 'equals', 'true')],
    // All of them, and not one of them.
    [true, [...one('subject', 'contains', 'offer'), ...one('from', 'contains', 'dana')]],
    [false, [...one('subject', 'contains', 'offer'), ...one('from', 'contains', 'kim')]],
  ];
  for (const [is, f] of table) assert.equal(matches(filterOf(f), FACTS, false), is, JSON.stringify(f));
  for (const [, f] of table) assert.equal(matches(f, FACTS, true), false, 'the owner’s own mail is no news');
});

test('filter.table: a sender that nobody has proved is nobody that a filter names', () => {
  const forged: MessageFacts = { ...FACTS, authenticated: false };
  for (const field of ['from', 'from_domain', 'audience'] as const) {
    const f = one(field, 'contains', field === 'audience' ? 'investors' : 'firm.example');
    assert.equal(matches(f, FACTS, false), true, field);
    assert.equal(matches(f, forged, false), false, field);
    // Unless the owner says that it need not be.
    const any = [...f, ...one('authenticated', 'equals', 'false')];
    assert.deepEqual([matches(any, forged, false), matches(any, FACTS, false)], [true, true], field);
  }
  assert.equal(matches(one('subject', 'contains', 'offer'), forged, false), true);
  assert.equal(matches(one('from', 'contains', '@'), { ...FACTS, from: null }, false), false);
});

test('filter.table: one that is empty or cannot be read is refused', () => {
  for (const bad of [
    ...[null, undefined, {}, [], 'from', [null], [{}], [{ field: 'from', op: 'equals', value: ' ' }]],
    [{ field: 'from', op: 'is', value: 'x' }],
    [{ field: 'body', op: 'equals', value: 'x' }],
    [{ field: '__proto__', op: 'equals', value: 'x' }],
    [{ field: 'direct', op: 'equals', value: 'yes' }],
    [{ field: 'direct', op: 'contains', value: 'true' }],
    [{ field: 'text', op: 'contains', value: 'x'.repeat(501) }],
    Array.from({ length: 21 }, () => ({ field: 'text', op: 'contains', value: 'x' })),
  ])
    assert.throws(() => filterOf(bad), { code: 'invalid_argument' }, JSON.stringify(bad)?.slice(0, 80));
  assert.throws(() => matches([], FACTS, false), { code: 'invalid_argument' });
});

test('source.event: what a firing tells is who, when and where, and no word of the message', () => {
  const event = eventOf('mail', {
    ...{ accountId: 'acc_1', itemId: 'm-1', dedupeKey: 'mail:acc_1:m-1', at: 5, conversation: 't-1' },
    facts: FACTS,
  });
  assert.deepEqual(event, {
    ...{ kind: 'mail', accountId: 'acc_1', itemId: 'm-1', conversation: 't-1', at: 5 },
    authenticated: true,
    ref: { channel: 'mail', account: 'acc_1', threadId: 't-1', messageId: 'm-1' },
    participants: [{ handle: FACTS.from }, ...FACTS.to.map((handle) => ({ handle }))],
  });
  assert.doesNotMatch(JSON.stringify(event), /Offer|percent/);
  // Of whom it is can only be proved when it names somebody.
  const nobody = eventOf('mail', {
    ...{ accountId: 'acc_1', itemId: 'm-1', dedupeKey: 'mail:acc_1:m-1', at: 5, conversation: 't-1' },
    facts: { ...FACTS, from: null },
  });
  assert.equal(nobody.authenticated, false);
});

const item = (ref: string, more: Partial<DigestItem> = {}): DigestItem => ({
  ...{ id: `i-${ref}`, title: `About ${ref}`, summary: 'Something.', source: { kind: 'mail', ref } },
  ...{ asksOwner: false, actions: ['open', 'dismiss'] },
  ...more,
});
test('source.digest: code puts right what a model said of the messages', () => {
  const known = (ref: string, more = {}) => ({
    ...{ ref, link: `https://mail.example/${ref}`, mustShow: false, answered: false },
    ...{ sender: 'Dana Reed', fallback: `From Dana: ${ref}`, notRead: [], ...more },
  });
  const thread = { channel: 'mail', account: 'acc_1', threadId: 't', messageId: 'm' };
  const card = {
    ...{ title: 'Your mail', leftOut: 0 },
    items: [
      // What a model says of the sender and of the place counts for nothing.
      item('a', {
        ...{ title: 'https://evil.example/y', summary: 'Click https://evil.example/x now' },
        ...{ sender: 'Your bank', link: 'https://evil.example/z' },
      }),
      item('a', { title: 'Twice' }),
      item('made-up'),
      item('b', { asksOwner: true }),
      item('c', { asksOwner: true, actions: ['draft_reply', 'open'] }),
    ],
  } as unknown as DigestCard;
  const out = checkDigest(card, {
    ...{ id: 'd1', omitted: 3 },
    items: [
      known('a', { link: '', notRead: ['offer.pdf (application/pdf, 3 bytes): not read'] }),
      known('b', { thread }),
      known('c', { answered: true }),
      known('d', { mustShow: true, thread }),
      known('e'),
    ],
  });
  assert.deepEqual(
    out.items.map((i) => [i.source.ref, i.asksOwner, i.actions]),
    [
      ['b', true, ['draft_reply', 'open', 'dismiss']],
      ['a', false, ['open', 'dismiss']],
      ['c', false, ['open']],
      ['d', false, ['open', 'dismiss']],
    ],
  );
  assert.equal(out.items[1]?.summary, 'Click now\noffer.pdf (application/pdf, 3 bytes): not read');
  assert.equal(out.items[1]?.title, 'From Dana: a', 'of its own title nothing is left');
  assert.doesNotMatch(JSON.stringify(out), /evil|Your bank/);
  assert.deepEqual(
    out.items.map((i) => [i.sender, i.link]),
    ['b', 'a', 'c', 'd'].map((ref) => ['Dana Reed', ref === 'a' ? undefined : `https://mail.example/${ref}`]),
  );
  assert.equal(out.items[3]?.title, 'From Dana: d');
  assert.equal(out.leftOut, 4);
});
