import { SHEETS_API } from '../files/google-sheets.ts';
import { googleRequest } from '../suites/google.ts';
import type { SetupGuide } from '../types.ts';
import { tryRegistration } from './registration.ts';

/** The programs of Google that the parts of the suite read. Each has to be switched on once for the project. */
const APIS = [
  ...['gmail.googleapis.com', 'calendar-json.googleapis.com', 'people.googleapis.com'],
  ...['drive.googleapis.com', SHEETS_API],
];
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
  place: 'Google’s developer console',
  // Each says what the owner sees, then the one thing to press. A step without a page goes on where the one before ended.
  steps: [
    {
      kind: 'open',
      url: `${CONSOLE}/projectcreate`,
      say: 'You see a form for a new project, which is only a name at Google. Write Xinu Bot in the box “Project name” and press “Create”.',
    },
    {
      kind: 'open',
      url: `${CONSOLE}/flows/enableapi?apiid=${APIS.join(',')}`,
      say: 'You see the question which project this is for. Choose Xinu Bot and press “Next”.',
    },
    { kind: 'open', say: 'You see the names of Gmail, Calendar, People, Drive and Sheets. Press “Enable”.' },
    {
      kind: 'open',
      url: `${CONSOLE}/auth/overview`,
      say: 'You see that nothing is set up here yet. Press “Get started”.',
    },
    {
      kind: 'open',
      say: 'You see a short form in four parts. Call the app Xinu Bot, choose “External”, and give your own address both times. At its end press “Create”.',
    },
    {
      kind: 'open',
      url: `${CONSOLE}/auth/audience`,
      say: 'You see the word “Testing”. Press “Publish app” and confirm it, or Google signs you out every seven days.',
    },
    {
      kind: 'open',
      url: `${CONSOLE}/auth/clients/create`,
      say: 'You see a list called “Application type”. Choose “Desktop app” in it and press “Create”.',
    },
    { kind: 'open', say: 'You see a window that says the client was created. Press “Download JSON”.' },
    {
      ...{ kind: 'enter', entry: 'client_id', secret: true, fromFile: 'google_client_json' },
      say: 'A small file is in your downloads now. Press “Choose file” and pick it.',
    },
    {
      ...{ kind: 'check', run: 'registration' },
      say: 'That was all. Press “Check”. Google will then warn that it has not checked this app. It is your own: go on over “Advanced” and “Go to Xinu Bot”.',
    },
  ],
  check(entered, at) {
    if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(entered['client_id'] ?? ''))
      return Promise.resolve(
        'This is another file. Choose the one that Google offered under “Download JSON”.',
      );
    return tryRegistration(at, googleRequest, entered, [
      [
        /invalid_client/,
        'Google does not know this file any more. Make a new “Desktop app” there and choose its file.',
      ],
      [
        /unauthorized_client/,
        'This file belongs to another type of app. Make a “Desktop app” there and choose its file.',
      ],
    ]);
  },
};
