import type { Credentials } from '../../connections/types.ts';
import { isObject, textIn } from '../shared/api-reader.ts';
import { healthOf } from '../shared/suite-part.ts';
import { type Transport, request, unreadable } from './request.ts';
import { type App, operation, text, word } from './tool.ts';

const id = { ...word, pattern: '^[0-9a-f]{24}$' };
const fields = 'name,desc,idList,idBoard,closed,due,url';
export function trello(http: Transport): App {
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
      can: { reads: ['your boards, lists and cards'], asks: ['adds or changes a card'] },
      note: 'Choose a Power-Up and generate a token on its API key page. People on the board can see changes. This connection cannot delete cards.',
      removeBy: 'revoke the token in your Trello settings.',
      identity: (_a, c) => who(c),
      async proof(_a, c, identity) {
        return { account: (identity ?? (await who(c))).shown, item: 'Your Trello profile is available.' };
      },
      health: (_a, c) => healthOf(() => who(c)),
    },
    description:
      'Find and read Trello cards. Get boards then lists to add a card or change its title, text or list.',
    operations: {
      boards: operation('read', {}, []),
      lists: operation('read', { board: id }, ['board']),
      find: operation('read', { query: word }, ['query']),
      read: operation('read', { id }, ['id']),
      add: operation('external_effect', { list: id, title: word, text }, ['list', 'title']),
      change: operation('external_effect', { id, title: word, text, list: id }, ['id']),
    },
    async call(op, a, c) {
      const get = (path: string) => request(http, 'trello', c, '/1/' + path);
      switch (op) {
        case 'boards':
          return get('members/me/boards?filter=open&fields=name');
        case 'lists':
          return get(`boards/${a['board']}/lists?filter=open&fields=name`);
        case 'find':
          return get(
            `search?modelTypes=cards&cards_limit=40&card_fields=${fields}&query=${encodeURIComponent(a['query'] ?? '')}`,
          );
        case 'read':
          return get(`cards/${a['id']}?fields=${fields}`);
        case 'add':
        case 'change': {
          const body = JSON.stringify({ name: a['title'], desc: a['text'], idList: a['list'] });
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
