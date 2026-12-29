import type { Credentials } from '../../connections/types.ts';
import type { Store } from '../../store/index.ts';
import { cardFile, upload } from './card-file.ts';
import { isObject, textIn } from '../shared/api-reader.ts';
import { healthOf } from '../shared/suite-part.ts';
import { type Transport, request, unreadable } from './request.ts';
import { type App, operation, text, word } from './tool.ts';

const id = { ...word, pattern: '^[0-9a-f]{24}$' };
const fields = 'name,desc,idList,idBoard,closed,due,url';
export function trello(http: Transport, store?: () => Store): App {
  const who = async (c: Credentials) => {
    const me = await request(http, 'trello', c, '/1/members/me?fields=username');
    if (!isObject(me) || !textIn(me, 'id')) return unreadable();
    return { service: 'trello', principal: textIn(me, 'id'), shown: textIn(me, 'username') };
  };
  return {
    descriptor: {
      id: 'trello',
      accountKind: 'trello',
      name: 'Trello',
      group: 'other',
      route: 'built_in',
      signIn: 'key',
      isUntried: true,
      entries: [
        { name: 'key', label: 'Power-Up API key', secret: true },
        { name: 'token', label: 'Personal read and write token', secret: true },
      ],
      keyPage: 'https://trello.com/power-ups/admin',
      can: {
        reads: ['boards, lists, cards and their attachments'],
        asks: ['adds or changes a card or attaches a file'],
      },
      note: 'Choose a Power-Up and generate a token on its API key page. People on the board can see changes. This connection cannot delete cards.',
      removeBy: 'revoke the token in your Trello settings.',
      identity: (_a, c) => who(c),
      async proof(_a, c, identity) {
        return { account: (identity ?? (await who(c))).shown, item: 'Your Trello profile is available.' };
      },
      health: (_a, c) => healthOf(() => who(c)),
    },
    description:
      'Find Trello cards by query and nextPage, then read a card. Add, edit, move or set due (day at 5pm, timestamp, or none). List attachments or attach one file shown in this chat.',
    operations: {
      boards: operation('read', {}, []),
      lists: operation('read', { board: id }, ['board']),
      find: operation('read', { query: word, page: { ...word, pattern: '^[0-9]{1,3}$' } }, ['query']),
      read: operation('read', { id }, ['id']),
      add: operation('external_effect', { list: id, title: word, text, due: word }, ['list', 'title']),
      change: operation('external_effect', { id, title: word, text, list: id, due: word }, ['id']),
      attachments: operation('read', { id }, ['id']),
      attach: operation(
        'external_effect',
        { id, name: word, sha256: { ...word, pattern: '^[a-f0-9]{64}$' } },
        ['id', 'name', 'sha256'],
      ),
    },
    details(op, a, _run, ctx) {
      if (op !== 'attach') return undefined;
      if (!store) return unreadable();
      const file = cardFile(store(), ctx, a);
      return { target: { file }, payload: Buffer.from(JSON.stringify({ card: a['id'], file })), risks: [] };
    },
    async call(op, a, c, _run, ctx) {
      const get = (path: string) => request(http, 'trello', c, '/1/' + path);
      switch (op) {
        case 'boards':
          return get('members/me/boards?filter=open&fields=name');
        case 'lists':
          return get(`boards/${a['board']}/lists?filter=open&fields=name`);
        case 'find': {
          const page = Number(a['page'] ?? 0);
          const data = await get(
            `search?modelTypes=cards&cards_limit=40&cards_page=${page}&card_fields=name,idList,idBoard,due,url&query=${encodeURIComponent(a['query'] ?? '')}`,
          );
          if (!isObject(data) || !Array.isArray(data['cards'])) return unreadable();
          return { cards: data['cards'], nextPage: data['cards'].length === 40 ? String(page + 1) : null };
        }
        case 'attachments':
          return get(`cards/${a['id']}/attachments?fields=name,url,bytes,mimeType,date`);
        case 'attach': {
          if (!store || !ctx) return unreadable();
          const file = cardFile(store(), ctx, a);
          const { type, body } = await upload(file, ctx);
          const data = await request(
            http,
            'trello',
            c,
            `/1/cards/${a['id']}/attachments?setCover=false`,
            'POST',
            body,
            { type },
          );
          const attached = Array.isArray(data) ? data[0] : data;
          if (!isObject(attached) || !textIn(attached, 'id')) return unreadable();
          return { id: textIn(attached, 'id'), name: file.name };
        }
        case 'read':
          return get(`cards/${a['id']}?fields=${fields}`);
        case 'add':
        case 'change': {
          const body = JSON.stringify({
            name: a['title'],
            desc: a['text'],
            idList: a['list'],
            due: a['due'] === 'none' ? null : a['due'],
          });
          if (body === '{}') return unreadable();
          const card = await request(
            http,
            'trello',
            c,
            op === 'add' ? '/1/cards' : '/1/cards/' + a['id'],
            op === 'add' ? 'POST' : 'PUT',
            body,
          );
          if (!isObject(card) || !textIn(card, 'id')) return unreadable();
          return { id: card['id'] ?? null };
        }
        default:
          return unreadable();
      }
    },
  };
}
