import type { Json, JsonObject } from '@xinu/proto';

/*
 * Which fields of what is stored and sent say something, and which ones hold the record together. Words go out of the
 * first alone: a message whose `type` or `role` says "[vault: Shed]" can be read by nobody. The test `content.fields`
 * walks every schema, so that a new field gets its place here.
 */

/** Words that somebody said or a program gave: the text itself, or each one of a list. */
export const CONTENT: ReadonlySet<string> = new Set([
  ...['a', 'about', 'account', 'alt', 'answer', 'aside', 'ask', 'atLeast', 'atMost', 'audience', 'b'],
  ...['bcc', 'caption', 'cc', 'change', 'chat', 'columns', 'contradicts', 'conversation', 'detail', 'diff'],
  ...['digestInput', 'disclosure', 'end', 'endNote', 'endPlace', 'fallback', 'goal', 'group', 'handle'],
  ...['hours', 'is', 'label', 'leg', 'letters', 'limit', 'line', 'link', 'markdown', 'means', 'more', 'name'],
  ...['not', 'note', 'notes', 'oneLine', 'oneOf', 'options', 'participants', 'path', 'payload', 'place'],
  ...[
    'placeholder',
    'prefix',
    'preview',
    'problem',
    'prompt',
    'question',
    'quote',
    'reason',
    'recipients',
    'reference',
  ],
  ...['result', 'right', 'room', 'round', 'rows', 'rowTitle', 'rule', 'say', 'score', 'sender'],
  'asksWho',
  ...['address', 'calendar', 'readers', 'request', 'service', 'sharedBy', 'show'],
  ...['start', 'startPlace', 'step', 'strong', 'accountName', 'known', 'notSent', 'mayHaveGone'],
  ...['device', 'every', 'forms', 'handles', 'pathPrefix', 'purpose', 'reads', 'warnings', 'writes'],
  ...['subject', 'summary', 'tag', 'taintSource', 'text', 'title', 'to'],
  ...['expected', 'given', 'pasted', 'wrote'],
  // What the owner is asked to do with a file.
  'wanted',
  // Of a form on the web: what it asks, what the owner and the site say, and what is typed there.
  ...[
    'address',
    'draft',
    'help',
    'last',
    'metric',
    'names',
    'period',
    'proposedBy',
    'said',
    'sends',
    'shown',
    'topic',
  ],
  ...['variant', 'what'],
  ...['tested', 'changes', 'overlaps'],
  // Of a post on X: whom it answers or names, where its links lead, and what the card says of it.
  ...['author', 'cashtags', 'description', 'follow', 'host', 'says'],
  // The folder that a bot looks for in the Notes, by the name that the owner or the bot has said.
  'within',
  // Of a call to a business: whom, what is said and agreed to there, and where the owner is reached.
  ...['asks', 'business', 'callback', 'mayAgree', 'number', 'opening', 'ordered', 'page', 'tells'],
  // Behind a call: the line of the sheet that allowed what was agreed, what is left to settle, and whose number it may be.
  ...['signed', 'left', 'maybe'],
  // The page where a login is typed in, the folder of a command, what a rule offers, and an account by its own name.
  ...['loginUrl', 'cwd', 'offer', 'sourceName'],
  // Behind a result: where a task stands, with the name that it has from the owner's words.
  'stands',
  ...['total', 'trip', 'unit', 'until', 'url', 'value', 'voiceReason', 'was', 'why', 'words', 'x', 'y'],
]);
/** Everything below them is content, by whatever name. With a point: under this parent alone. */
export const WHOLE: ReadonlySet<string> = new Set([
  ...['args', 'cells', 'claims', 'fields', 'notes', 'query', 'target', 'task.body', 'values'],
  // Elsewhere `from` is a number or a kind.
  ...['changes.from', 'mail.from'],
  // What somebody who calls wants, in their words. Elsewhere `wants` holds the names of tools.
  'caller.wants',
]);
/** What holds a record together: kinds, states, times, digests, names of rows, models and machines. */
export const FORM: ReadonlySet<string> = new Set([
  ...[
    'approvalKeyId',
    'askId',
    'at',
    'audienceDigest',
    'body',
    'bot',
    'brand',
    'bundleId',
    'by',
    'candidates',
  ],
  ...[
    'card',
    'cause',
    'channel',
    'claimedBy',
    'code',
    'codeSource',
    'commit',
    'component',
    'control',
    'counts',
  ],
  ...[
    'current',
    'date',
    'day',
    'decidedBy',
    'deviceId',
    'edge',
    'emoji',
    'ending',
    'field',
    'folderId',
    'from',
  ],
  ...['grantId', 'handoffId', 'icon', 'id', 'key', 'keyId', 'kind', 'language', 'letter', 'lines', 'lint'],
  ...['machine', 'marks', 'mediaType', 'membersDigest', 'messageId', 'model', 'nodeId', 'nonce', 'of'],
  ...['operation', 'origin', 'pick', 'privateSources', 'profile', 'provider', 'range', 'readAt', 'ref'],
  ...[
    'refs',
    'resource',
    'runId',
    'scope',
    'section',
    'selection',
    'sha256',
    'sig',
    'signedBy',
    'site',
    'sort',
  ],
  ...['source', 'space', 'state', 'threadId', 'threadTs', 'tool', 'toolDigest', 'user', 'version'],
  ...['choices', 'chosen', 'entity', 'reworded', 'taken'],
  // The registered name of the part of the daemon that composes a view again.
  'ready',
  // Of a form on the web: sites, digests and pictures.
  ...['after', 'before', 'file', 'formDigest', 'origins', 'receives', 'termsDigest'],
  // The id of one, or the name of long work: that one is taken anew from its message when the message changes (`reworded`).
  'task',
  // Of what the owner signs: digests, ids, the names of tools and of a slot in the Keychain, and a site.
  ...['digest', 'domain', 'firingId', 'grants', 'mandateId', 'packages', 'pendingId', 'replaces', 'secret'],
  'tools',
  // Names of the checks of a file, which are ours.
  ...['check', 'failed'],
  // The ids of what the owner has signed for in the Notes. Their names never stand in the question.
  ...['accounts', 'folders'],
  // Of a proposed way of doing something: what becomes of it, how its programs were tried, and the names of tools.
  ...['becomes', 'mark', 'trial', 'wants'],
  // Of a form that signs a coding agent in: the company at whose page that is.
  'once',
  // The numbers of posts on X, and the action before one in a series.
  ...['edits', 'follows', 'like', 'postId'],
  // Of a call: its ids, that of a promise made in it, and the name of a time zone.
  ...['accountId', 'actionId', 'promise', 'zone'],
  // Of a look at a camera: its id, and what it shows and lets hear. That is base64, goes to one device and is kept nowhere.
  ...['look', 'picture', 'sound'],
  // Of what the vault gives out: made by a key, as `sig` is.
  'signature',
]);
/** What names a kind also in the words of a call: a tool that is asked to "[vault: Shed]" instead of to "send" fails. */
const NAMES_A_KIND: ReadonlySet<string> = new Set(['id', 'kind', 'op', 'operation', 'role', 'state', 'type']);

export const isObject = (v: Json | undefined): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export interface Visitor {
  text(s: string): string;
  /** The name of a field in the words of a call, where a program can write anything. */
  key(s: string): string;
  /** After the fields of an object are done; `before` is what it was. */
  object?(after: JsonObject, before: JsonObject): JsonObject;
  /** Also a number in a field of the record itself, and not only one in what a program was given. */
  numbers?: boolean;
  /** Another visitor for all of an object, or null: it stays as it is. */
  enter?(v: JsonObject, name: string): Visitor | null;
}
/** `args`: the words of a call, of which nothing reads the names of its fields again. */
type Whole = 'args' | 'all' | null;

/** A secret of figures can stand as a number. A smaller one is a count or a place, and a short code only given to a program. */
const [LEAST_GIVEN, LEAST_KEPT] = [100, 1000];

/** The value with other words in its content, and otherwise as it is. A text by itself is content. */
export function inContent(value: Json, visitor: Visitor, whole: Whole = null): Json {
  const go = (v: Json, name: string, whole: Whole, is: Visitor): Json => {
    if (typeof v === 'string') return whole !== null || name === '' || CONTENT.has(name) ? is.text(v) : v;
    if (typeof v === 'number') {
      const isRead = whole !== null || (is.numbers === true && !FORM.has(name));
      if (!isRead || Math.abs(v) < (whole === null ? LEAST_KEPT : LEAST_GIVEN)) return v;
      const [said, next] = [String(v), is.text(String(v))];
      return next === said ? v : next;
    }
    if (Array.isArray(v)) return v.map((x) => go(x, name, whole, is));
    if (!isObject(v)) return v;
    const its = is.enter === undefined ? is : is.enter(v, name);
    if (its === null) return v;
    // The name beside the words of a call is the tool's, and why an answer ended is a word of ours.
    const ours = 'args' in v ? ['name'] : 'output' in v ? ['reason', 'aside'] : [];
    const out = Object.fromEntries(
      Object.entries(v).map(([key, inner]): [string, Json] => {
        // Beside the words of a call it names those that its tool forgets, and only these names stay. Elsewhere it is what a
        // call left to settle.
        if (key === 'left' && whole === null && 'args' in v && 'operation' in v && Array.isArray(inner))
          return [key, inner.map((x) => (typeof x === 'string' ? x : go(x, key, null, its)))];
        if (typeof inner === 'string' && (NAMES_A_KIND.has(key) || ours.includes(key))) return [key, inner];
        // On a find, lines are notes for a meeting. Elsewhere they can be a count or a signed preview.
        const meetingNotes = key === 'lines' && 'findId' in v;
        const isWhole = meetingNotes || WHOLE.has(key) || WHOLE.has(`${name}.${key}`);
        const below = whole ?? (key === 'args' ? 'args' : isWhole ? 'all' : null);
        return [whole === 'args' ? its.key(key) : key, go(inner, key, below, its)];
      }),
    );
    return its.object?.(out, v) ?? out;
  };
  return go(value, '', whole, visitor);
}
