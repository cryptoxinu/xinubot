import { execFile } from 'node:child_process';
import type { Json } from '@xinu/proto';
import { ConnectionError } from '../../connections/oauth.ts';
import type { Credentials } from '../../connections/types.ts';
import { XinuError } from '../../errors.ts';
import type { Letter } from '../mail/letter.ts';
import { isObject, jsonOf } from '../shared/api-reader.ts';
import { healthOf } from '../shared/suite-part.ts';
import { key, unreadable } from './request.ts';
import { type App, item, operation, text, word } from './tool.ts';

export type Ask = (q: Record<string, unknown>, signal?: AbortSignal) => Promise<Json>;
export function macError(code: Json | undefined): XinuError {
  const message =
    code === 'permission'
      ? 'Allow Xinu Connect to control Mail or Things in System Settings, Privacy & Security, Automation.'
      : code === 'original'
        ? 'Open the original message in Mail and let it finish downloading.'
        : code === 'account'
          ? 'Enable exactly one Mail account with this sending address.'
          : code === 'updateRejected'
            ? 'Things rejected the update. Check the to-do and copy the current authorization token from Things settings into Connections.'
            : code === 'cancelled'
              ? 'The app cancelled the request.'
              : code === 'unavailable'
                ? 'Install the app in Applications on the Mac running the bot.'
                : 'Check Xinu Connect and the app on the Mac that runs the bot.';
  return new XinuError('tool_failed', message);
}
/** A signed, fixed-purpose application, never a shell. Neither text nor an app token goes into argv. */
const helper = '/Applications/Xinu Connect.app/Contents/MacOS/XinuConnect';
const invoke: Ask = (q, signal) =>
  new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const child = execFile(
      helper,
      [],
      { signal, encoding: 'buffer', timeout: 40000, maxBuffer: 1024 * 1024 },
      (error, out) => {
        if (error) {
          reject(new ConnectionError('host_permission'));
          return;
        }
        const reply = jsonOf(out);
        if (!isObject(reply) || reply['error']) {
          reject(macError(isObject(reply) ? reply['error'] : undefined));
          return;
        }
        resolve(reply);
      },
    );
    child.stdin?.on('error', () => reject(new ConnectionError('host_permission')));
    child.stdin?.end(JSON.stringify(q));
  });

// Launch Services delivers a callback to one instance. Start the next only after this one exits.
let available = Promise.resolve();
const askMac: Ask = (q, signal) => {
  const result = available.then(() => invoke(q, signal));
  available = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
};

export async function localDraft(letter: Letter, signal: AbortSignal, ask: Ask = askMac): Promise<void> {
  const { from, to, cc, bcc, subject, files, answers } = letter;
  const result = await ask(
    {
      kind: 'mail',
      from: from.address,
      to,
      cc,
      bcc,
      subject,
      text: Buffer.from(letter.text).toString(),
      reply: answers?.id,
      files: files.map((f) => ({ name: f.name, bytes: Buffer.from(f.data).toString('base64') })),
    },
    signal,
  );
  if (!isObject(result) || result['saved'] !== true) return unreadable();
}

type Local = 'bear' | 'things';
export function macCommand(
  ask: Ask,
  service: Local,
  op: string,
  a: Record<string, string>,
  c: Credentials,
): Promise<Json> {
  const { id, title, text, query, mode, when, completed, deadline } = a;
  if (service === 'things' && text && [...text].length > 10000)
    throw new XinuError('invalid_argument', 'Things notes can have at most 10,000 characters.');
  if (service === 'things' && (op === 'read' || op === 'find'))
    return ask({ kind: 'things', id, query }, c.signal);
  const bear = service === 'bear';
  const prefix = bear ? 'bear://x-callback-url/' : 'things:///';
  const run = (verb: string, values: Record<string, string | undefined>) => {
    const args = Object.entries(values).flatMap(([k, v]) =>
      v === undefined ? [] : [k + '=' + encodeURIComponent(v)],
    );
    return ask({ kind: service, url: prefix + verb + '?' + args.join('&') }, c.signal);
  };
  if (bear) {
    switch (op) {
      case 'find':
        return run('search', { term: query, token: key(c), show_window: 'no' });
      case 'read':
        return run('open-note', { id, show_window: 'no', open_note: 'no', exclude_trashed: 'yes' });
      case 'add':
        return run('create', { title, text, open_note: 'no' });
      case 'change':
        return run('add-text', { id, text, mode: mode ?? 'append', open_note: 'no', exclude_trashed: 'yes' });
      default:
        return unreadable();
    }
  }
  if (op === 'add') return run('add', { title, notes: text, when, deadline });
  if (op === 'change' && (title || text || when || completed || deadline))
    return run('update', { id, title, notes: text, when, deadline, completed, 'auth-token': key(c) });
  return unreadable();
}

export function localApp(service: Local, ask: Ask = askMac): App {
  const bear = service === 'bear';
  const name = bear ? 'Bear' : 'Things';
  const notes = { ...text, maxLength: 10000 };
  const check = (c: Credentials) =>
    bear
      ? ask({ kind: 'bear', url: 'bear://x-callback-url/tags?token=' + encodeURIComponent(key(c)) }, c.signal)
      : ask({ kind: 'things', check: true }, c.signal);
  return {
    descriptor: {
      id: service,
      name,
      group: 'apple',
      route: 'built_in',
      signIn: 'key',
      accountKind: service,
      isUntried: true,
      entries: [
        {
          name: 'token',
          label: bear ? 'Bear application token' : 'Things URL scheme authorization token',
          secret: true,
        },
      ],
      note: bear
        ? 'Install Xinu Connect on the Mac running the bot. Use the token in Bear’s settings. Encrypted notes stay in Bear.'
        : 'On the Mac running the bot, install Xinu Connect and enable Things URLs. Allow Automation for reading. Only to-dos are covered, not repeating rules.',
      can: {
        reads: [bear ? 'notes in Bear' : 'to-dos in Things'],
        asks: [bear ? 'changes a note' : 'changes a to-do'],
      },
      removeBy: 'remove this connection and reset the token in ' + name + '.',
      identity: () => Promise.resolve({ service, principal: 'local', shown: name + ' on this Mac' }),
      async proof(_a, c) {
        await check(c);
        return {
          account: name,
          item: bear
            ? 'Bear answered the tag request.'
            : 'Things returned its version. The first update will check the token.',
        };
      },
      health: (_a, c) => healthOf(() => check(c)),
    },
    description: bear
      ? 'Read, find, add or change Bear notes by ID. Change appends by default. Replace keeps the title.'
      : 'Find or read Things to-dos, add one or change one by ID. Text replaces notes (10,000 characters). Use dates for when and deadline.',
    operations: {
      read: operation('read', { id: item }, ['id']),
      find: operation('read', { query: word }, ['query']),
      add: operation(
        'external_effect',
        { title: word, ...(bear ? { text } : { text: notes, when: word, deadline: word }) },
        ['title'],
      ),
      change: bear
        ? operation('external_effect', { id: item, text, mode: { enum: ['append', 'prepend', 'replace'] } }, [
            'id',
            'text',
          ])
        : operation(
            'external_effect',
            {
              id: item,
              title: word,
              text: notes,
              when: word,
              deadline: word,
              completed: { enum: ['true', 'false'] },
            },
            ['id'],
          ),
    },
    call: (op, args, c) => macCommand(ask, service, op, args, c),
  };
}
