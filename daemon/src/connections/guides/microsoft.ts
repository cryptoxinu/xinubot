import { microsoftRequest } from '../suites/microsoft.ts';
import type { SetupGuide } from '../types.ts';
import { tryRegistration } from './registration.ts';

const REGISTRATIONS =
  'https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade/quickStartType~/null/sourceType/Microsoft_AAD_IAM';

/** One program without a secret, for accounts of any organisation and personal ones. */
export const microsoftGuide: SetupGuide = {
  id: 'microsoft',
  name: 'Microsoft 365',
  ownedBy: 'personal_account',
  serves: 'several_accounts',
  // Microsoft wants a directory first, which a private person has to open.
  minutes: 20,
  place: 'Microsoft’s page for app registrations',
  steps: [
    {
      kind: 'open',
      url: REGISTRATIONS,
      say: 'You see a list of apps, and it may be empty. Press “New registration”.',
    },
    {
      kind: 'open',
      say: 'You see a form. Write Xinu Bot in the box “Name”. Then, of the kinds of account, choose the one that names any organisation and personal accounts.',
    },
    {
      kind: 'copy',
      value: 'http://localhost',
      say: 'Lower in the same form you see “Redirect URI”. Choose “Public client” in the list, paste this address beside it and press “Register”.',
    },
    {
      ...{ kind: 'enter', entry: 'client_id', secret: false },
      say: 'You see the page of your new app. Copy what stands beside “Application (client) ID” and paste it here.',
    },
    {
      ...{ kind: 'check', run: 'registration' },
      say: 'That was all. Press “Check”, and Xinu Bot asks Microsoft whether it knows the ID.',
    },
  ],
  check(entered, at) {
    if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(entered['client_id'] ?? ''))
      return Promise.resolve(
        'This is something else. The “Application (client) ID” has five groups of letters and digits.',
      );
    return tryRegistration(at, microsoftRequest, entered, [
      [
        /AADSTS700016|unauthorized_client/,
        'Microsoft does not know this ID. Copy the one beside “Application (client) ID”, not another one of the page.',
      ],
      [
        /AADSTS7000218|invalid_client/,
        'Under “Redirect URI” the kind “Web” was chosen. Add http://localhost as “Public client” instead.',
      ],
      [
        /AADSTS50011/,
        'The address http://localhost is missing. Add it under “Authentication” as “Public client”.',
      ],
    ]);
  },
};
