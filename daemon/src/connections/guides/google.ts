import { googleRequest } from '../suites/google.ts';
import type { SetupGuide } from '../types.ts';
import { tryRegistration } from './registration.ts';

/** The programs of Google that the parts of the suite read. Each has to be switched on once for the project. */
const APIS = ['gmail.googleapis.com', 'calendar-json.googleapis.com', 'drive.googleapis.com'];
const CONSOLE = 'https://console.cloud.google.com';

/**
 * One project whose program every account of the owner may use, personal and work. It is published, for in a project
 * under test Google ends each sign-in after seven days.
 */
export const googleGuide: SetupGuide = {
  id: 'google',
  name: 'Google',
  ownedBy: 'personal_account',
  serves: 'several_accounts',
  minutes: 15,
  place: "Google's developer console",
  steps: [
    {
      kind: 'open',
      url: `${CONSOLE}/projectcreate`,
      say: 'Make a project. Call it Xinu Bot, then press Create.',
    },
    {
      kind: 'open',
      url: `${CONSOLE}/flows/enableapi?apiid=${APIS.join(',')}`,
      say: 'Choose the project Xinu Bot, then press Next and Enable.',
    },
    {
      kind: 'open',
      url: `${CONSOLE}/auth/overview`,
      say: 'Press Get started. Call the app Xinu Bot, choose External, and give your own address twice.',
    },
    {
      kind: 'open',
      url: `${CONSOLE}/auth/audience`,
      say: 'Press Publish app and confirm. Without this Google signs you out every seven days.',
    },
    {
      kind: 'open',
      url: `${CONSOLE}/auth/clients/create`,
      say: 'Choose Desktop app, press Create, then Download JSON.',
    },
    {
      ...{ kind: 'enter', entry: 'client_id', secret: true, fromFile: 'google_client_json' },
      say: 'Choose the file that you just downloaded.',
    },
    { kind: 'check', run: 'registration', say: 'Xinu Bot asks Google whether it knows this file.' },
  ],
  check(entered, at) {
    if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(entered['client_id'] ?? ''))
      return Promise.resolve('This is not the file of a Desktop app. Download it again and choose it here.');
    return tryRegistration(at, googleRequest, entered, [
      [
        /invalid_client/,
        'Google does not know this file any more. Make a new Desktop app and choose its file.',
      ],
      [/unauthorized_client/, 'This file is not of a Desktop app. Make one, and choose its file.'],
    ]);
  },
};
