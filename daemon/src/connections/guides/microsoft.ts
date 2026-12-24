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
  minutes: 10,
  place: 'Microsoft’s page for app registrations',
  steps: [
    {
      kind: 'open',
      url: REGISTRATIONS,
      say: 'Press New registration. Call it Xinu Bot, and choose the widest kind of account: any organisation and personal accounts.',
    },
    {
      kind: 'copy',
      value: 'http://localhost',
      say: 'Under Redirect URI choose Public client, paste this address, then press Register.',
    },
    {
      ...{ kind: 'enter', entry: 'client_id', secret: false },
      say: 'Copy the Application (client) ID from the page and paste it here.',
    },
    { kind: 'check', run: 'registration', say: 'Xinu Bot asks Microsoft whether it knows this ID.' },
  ],
  check(entered, at) {
    if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(entered['client_id'] ?? ''))
      return Promise.resolve(
        'This is not an Application (client) ID. It has five groups of letters and digits.',
      );
    return tryRegistration(at, microsoftRequest, entered, [
      [
        /AADSTS700016|unauthorized_client/,
        'Microsoft does not know this ID. Copy the Application (client) ID, and not another one of the page.',
      ],
      [
        /AADSTS7000218|invalid_client/,
        'Under Redirect URI the kind Web was chosen. Add http://localhost as Public client instead.',
      ],
      [
        /AADSTS50011/,
        'The address http://localhost is missing. Add it under Authentication as Public client.',
      ],
    ]);
  },
};
